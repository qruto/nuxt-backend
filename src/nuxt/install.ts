import { getAddDependencyCommand, useTerminal, type NuxtTerminal } from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'
import { existsSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import { isCI } from 'std-env'
import { backendFileName } from '../backend-file'
import { execBinary, packageManagerOf } from '../cli/deploy/package-manager'
import { packageDir } from '../dirs'
import { runsConvexAuth } from '../convex-auth'
import { STARTER_CATALOG_NAMES, STARTER_CATALOGS, type StarterCatalogName } from '../cli/billing/starter-catalogs'
import { hasBilling, startBilling } from '../cli/capability-files'
import { addedDependencies, formatNextSteps, installDeclaredDependencies, SETUP_RUNNING, setUpProject } from '../setup'
import { logger } from './logger'

// The module's install step: `npx nuxt module add nuxt-backend` installs the
// package, lists it in `modules`, then runs `nuxt prepare`, where Nuxt calls
// the module's `onInstall` once (it records the version in `.nuxtrc`). That
// step is the whole setup `npx nuxt-backend init` does, plus the `convex`
// install, asked at the terminal that ran it.

/** What the install step needs from its surroundings, injectable for tests. */
export interface InstallSurroundings {
  terminal: Pick<NuxtTerminal, 'prompt' | 'withTerminal'>
  /** Whether a person is at the terminal to answer: never in CI or a test run. */
  interactive: boolean
  /** The project's package manager: `npm`, `pnpm`, `yarn` or `bun`. */
  packageManager: () => Promise<string>
  /** Install what the manifest declares; whether it worked. */
  install: (rootDir: string, packageManager: string) => boolean
  log: (line: string) => void
}

/** Whether a person can answer at this terminal: both ends a TTY, outside CI. */
function terminalIsInteractive(terminal: Pick<NuxtTerminal, 'interactive'>): boolean {
  if (isCI) return false
  return terminal.interactive || (process.stdin.isTTY === true && process.stdout.isTTY === true)
}

function defaultSurroundings(nuxt: Nuxt): InstallSurroundings {
  const terminal = useTerminal()
  return {
    terminal,
    interactive: terminalIsInteractive(terminal),
    packageManager: async () => (await getAddDependencyCommand('convex', nuxt.options.rootDir)).split(' ')[0]!,
    install: installDeclaredDependencies,
    log: line => logger.info(line.replace(/^\[nuxt-backend\] /, '')),
  }
}

/**
 * Set the project up on install, at an interactive terminal under
 * `nuxt prepare` or `nuxt dev`. Anywhere else (a build, CI, a test run, an
 * agent without a terminal), or when the person cancels the question, it
 * writes nothing and names `init`, which does the same. An app that has its
 * `backend.ts`, such as a fresh copy of the starter, is not told to set up.
 */
export async function installProject(nuxt: Nuxt, given: Partial<InstallSurroundings> = {}): Promise<void> {
  // The apps inside this package's own repository (the website, the
  // examples, the test fixtures) use it from source: there is nothing to set up.
  if (isInside(nuxt.options.rootDir, packageDir)) return
  // Inside the install a setup runs: that setup asks, writes and names the next steps.
  if (process.env[SETUP_RUNNING]) return
  const surroundings = { ...defaultSurroundings(nuxt), ...given }
  const { terminal, log } = surroundings
  const prepareOrDev = nuxt.options.dev || nuxt.options._prepare
  const rootDir = nuxt.options.rootDir
  const init = `run \`${execBinary(packageManagerOf(rootDir), 'nuxt-backend init')}\` to write the backend files, .env.example and the agent files.`
  if (nuxt.options.test || !prepareOrDev || !surroundings.interactive) {
    nameSetup(rootDir, init, log)
    return
  }

  const sellable = !runsConvexAuth(rootDir) && !await hasBilling(rootDir)
  const answers = await ask(terminal, { sellable })
  if (!answers) {
    log(`nuxt-backend is installed, and its setup was cancelled: nothing was written. When you are ready, ${init}`)
    return
  }
  const setup = setUpProject(rootDir, { agents: answers.agents, print: log })
  const started = answers.catalog ? await startBilling(rootDir, answers.catalog, log) : undefined
  for (const { message } of started?.byHand ?? []) log(message)
  const installed = addedDependencies(setup) && await installAdded(rootDir, surroundings)
  log(formatNextSteps(setup, { installed, billing: started ? 'started' : sellable ? 'none' : undefined }))
}

/** Name the setup nobody is there to answer, unless the app has its `backend.ts`: `init` wrote it, or it came with a template. */
function nameSetup(rootDir: string, init: string, log: InstallSurroundings['log']): void {
  if (!existsSync(join(rootDir, backendFileName(rootDir)))) log(`nuxt-backend is installed. Its setup runs at an interactive terminal: ${init}`)
}

/** Install the dependencies setup added; whether it worked. */
async function installAdded(rootDir: string, { packageManager: nameOf, install, terminal, log }: InstallSurroundings): Promise<boolean> {
  const packageManager = await nameOf()
  log(`Installing the dependencies setup added with ${packageManager}...`)
  const installed = await terminal.withTerminal(async () => install(rootDir, packageManager))
  if (!installed) log(`Installing did not finish: run \`${packageManager} install\` yourself.`)
  return installed
}

/** What the person chose at the terminal. */
interface Answers {
  /** Whether to write the agent files. */
  agents: boolean
  /** The first catalog to turn billing on with; `null` for an app that sells nothing yet. */
  catalog: StarterCatalogName | null
}

/** Ask what setup writes, what the app sells only where it can start to; `undefined` once a question is cancelled. */
async function ask(terminal: Pick<NuxtTerminal, 'prompt'>, { sellable }: { sellable: boolean }): Promise<Answers | undefined> {
  // Ctrl+C and Esc answer null: without `cancel` they would answer `initial`.
  const agents: unknown = await terminal.prompt('Write the files your coding agent reads (an AGENTS.md section, the agent skills and the nuxt-backend server in .mcp.json)?', { type: 'confirm', initial: true, cancel: 'null' })
  if (typeof agents !== 'boolean') return undefined
  if (!sellable) return { agents, catalog: null }
  const sells: unknown = await terminal.prompt('What will your app sell? The answer writes its first plans, to change as you like.', {
    type: 'select',
    initial: NOTHING,
    cancel: 'null',
    options: [
      { value: NOTHING, label: 'Nothing yet', hint: 'billing stays off until you add it' },
      ...STARTER_CATALOG_NAMES.map(name => ({ value: name, label: STARTER_CATALOGS[name].sells, hint: STARTER_CATALOGS[name].hint })),
    ],
  })
  if (sells === NOTHING) return { agents, catalog: null }
  const catalog = STARTER_CATALOG_NAMES.find(name => name === sells)
  return catalog && { agents, catalog }
}

/** The answer of an app that sells nothing yet. */
const NOTHING = 'nothing'

/** Whether `path` is `dir` or below it. */
function isInside(path: string, dir: string): boolean {
  const to = relative(dir, path)
  return !to.startsWith('..') && !isAbsolute(to)
}

/** On a newer version than the one `.nuxtrc` recorded: say what brings the app's own files to it, and change nothing. */
export function announceUpgrade(previousVersion: string, version: string, log: (line: string) => void = line => logger.info(line)): void {
  log(`nuxt-backend ${previousVersion} → ${version}: read the changelog (https://nuxt-backend.dev/docs/operate/releases/changelog), then run \`npx nuxt-backend doctor --fix\`.`)
}
