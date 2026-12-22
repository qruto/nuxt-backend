/**
 * The commands `nuxt-backend upgrade` names next, in the order they run:
 * what the rest of the upgrade takes from here, by what the report found.
 * A step that is no command is a comment line.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { installedVersion } from '../../agents'
import { billingProviderName } from '../../convex/billing/providers/index'
import { readEnvFiles } from '../../deployment'
import { dependencyRange, peerRanges } from '../../dirs'
import { resolveFunctionsDir } from '../../functions-dir'
import { readTextIfPresent } from '../../source-text'
import { MANAGED_FILE_TEMPLATES } from '../../templates'
import { DEPLOY_COMMAND } from '../deploy/host'
import { packageManagerOf } from '../deploy/package-manager'
import type { UpgradeReport } from '../upgrade'

/** The edits of the move from 0.6, as a line of the list. */
const EDITS = '# Make the edits: https://nuxt-backend.dev/docs/operate/releases/upgrade#from-06-to-070'

/** The release line a caret range stays on: `0.5` of `^0.5.1`, `2` of `^2.7.0`. */
function lineOf(range: string): string | undefined {
  const [, major, minor] = /(\d+)\.(\d+)/.exec(range) ?? []
  return major === '0' ? `0.${minor}` : major
}

/**
 * The components the managed `convex.config.ts` mounts that the app lists
 * itself on another release line than the package calls them by, each at
 * the line to install. `convex.config.ts` mounts the app's copy, so one
 * left behind runs under calls it does not answer.
 */
function componentsToInstall(listed: Record<string, string>): string[] {
  return [...MANAGED_FILE_TEMPLATES['convex.config.ts'].matchAll(/'(@convex-dev\/[\w-]+)\/convex\.config'/g)].flatMap(([, name]) => {
    const line = lineOf(dependencyRange(name!))
    return listed[name!] && lineOf(listed[name!]!) !== line ? [`${name}@${line}`] : []
  })
}

/** The lowest version a range takes, as numbers to compare: `[0, 0, 69]` of `>=0.0.69`. `undefined` for a tag. */
function floorOf(range: string): number[] | undefined {
  const [, ...parts] = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(range) ?? []
  return parts.length > 0 ? parts.map(part => Number(part ?? 0)) : undefined
}

/** Whether `version` is under the lowest one `range` takes. */
function isBelow(version: string, range: string): boolean {
  const [has, needs] = [floorOf(version), floorOf(range)]
  const at = has && needs ? has.findIndex((part, index) => part !== needs[index]) : -1
  return at >= 0 && has![at]! < needs![at]!
}

/**
 * The optional packages the app lists on a version older than this release
 * takes, such as `convex-test`: npm refuses the whole install over one.
 * `convex` is in the install anyway.
 */
function peersToInstall(rootDir: string, listed: Record<string, string>): string[] {
  return Object.entries(peerRanges()).flatMap(([name, range]) => {
    if (name === 'convex' || !listed[name]) return []
    const { version = listed[name] } = JSON.parse(readTextIfPresent(join(rootDir, 'node_modules', name, 'package.json')) ?? '{}') as { version?: string }
    const tag = /^\d/.test(range) ? range : range.startsWith('>=') ? 'latest' : lineOf(range)
    return isBelow(version, range) ? [`${name}@${tag}`] : []
  })
}

/** The install: the package where the app holds another version, and the packages that move with it. */
function installStep(rootDir: string, to: string): string[] {
  const { dependencies, devDependencies } = JSON.parse(readTextIfPresent(join(rootDir, 'package.json')) ?? '{}') as Partial<Record<'dependencies' | 'devDependencies', Record<string, string>>>
  const listed = { ...devDependencies, ...dependencies }
  const packages = [...installedVersion(rootDir) === to ? [] : [`nuxt-backend@${to}`, 'convex@latest'], ...new Set([...componentsToInstall(listed), ...peersToInstall(rootDir, listed)])]
  const manager = packageManagerOf(rootDir)
  return packages.length > 0 ? [`${manager} ${manager === 'npm' ? 'install' : 'add'} ${packages.join(' ')}`] : []
}

/** Whether the app sells through Polar: its env names no other provider. */
function sellsThroughPolar(rootDir: string): boolean {
  try {
    return billingProviderName({ ...readEnvFiles(rootDir), ...process.env }.BILLING_PROVIDER || undefined) === 'polar'
  }
  catch {
    return false
  }
}

/**
 * The billing commands around the push. Polar's sync comes last: it detaches
 * the credit benefits 0.6 made, and Polar takes their credits back at once,
 * so the resync carries the balances over first. On another provider, the
 * backend being pushed reads the ids the sync adopts, so it comes before.
 */
function billingSteps(rootDir: string, moving: boolean, prod: boolean): { before: string[], after: string[] } {
  if (!existsSync(join(rootDir, resolveFunctionsDir(rootDir), 'billing.catalog.ts'))) return { before: [], after: [] }
  const sync = `npx nuxt-backend billing sync${prod ? ' --env production --yes' : ''}`
  const resync = `npx nuxt-backend billing resync${prod ? ' --prod --yes' : ''}`
  return sellsThroughPolar(rootDir) ? { before: [], after: [resync, sync] } : { before: moving ? [sync] : [], after: [resync] }
}

/** The steps left after this run, in order. */
export function nextCommands(rootDir: string, report: Omit<UpgradeReport, 'next'>, prod: boolean): string[] {
  const upgrade = `npx nuxt-backend upgrade${prod ? ' --prod --yes' : ''}`
  const moving = report.layout.moved || report.layout.delete.length > 0
  // Either half may be the one that says the deployment runs an older backend.
  const state = report.erasures.state === 'needs-push' ? 'needs-push' : report.migrations.state
  const push = state === 'needs-push' || state === 'skipped'
  const { before, after } = billingSteps(rootDir, moving, prod)
  return [
    ...installStep(rootDir, report.to),
    ...report.dryRun ? [upgrade] : [],
    ...report.from === report.to ? [] : ['npx nuxt-backend init --agents'],
    ...moving ? [EDITS] : [],
    'npx nuxt typecheck',
    ...push ? [...before, prod ? DEPLOY_COMMAND : 'npx nuxt-backend dev', upgrade] : [],
    ...state === 'failed' ? [] : after,
    `npx nuxt-backend doctor${prod ? ' --prod' : ''}`,
  ]
}
