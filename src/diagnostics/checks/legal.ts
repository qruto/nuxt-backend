import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { APP_CONFIG_FILES, brandSourceDirs, exportedObject, literal, property } from '../../brand-file'
import { LEGAL_PAGE_KEYS, neededLegalKeys } from '../../convex/auth/account/legal'
import { unwrapped } from '../../labels-file'
import { isPageOff, resolvePagePath } from '../../pages'
import { pathsSourceOf } from '../../paths-file'
import { type Magicast, type Node, parse } from '../../source-text'
import type { AppConfig } from '../context'
import { finding, type PreflightFinding } from '../findings'

/**
 * Whether an object literal of app.config sets a key, a nested one by its
 * path. What can't be read without running the app (an imported object, a
 * spread that may hold the key, a call) counts as set: the finding names
 * only what is surely missing.
 */
function sets(object: Node | undefined, [key, ...rest]: readonly string[]): boolean {
  const node = unwrapped(object)
  if (!node) return false
  if (key === undefined) {
    if (node.type === 'ArrayExpression') return (node.elements as unknown[]).length > 0
    const text = literal(node)
    return text === undefined || text.trim() !== ''
  }
  if (node.type !== 'ObjectExpression') return true
  const value = property(node, key)
  return value ? sets(value, rest) : (node.properties as Node[]).some(entry => entry.type === 'SpreadElement')
}

/** What each `app.config` of the app and its layers exports, the app's own first; `null` for one that does not parse. */
function appConfigs(magicast: Magicast, srcDirs: readonly string[]): Array<Node | null> {
  return srcDirs.flatMap((dir) => {
    const file = APP_CONFIG_FILES.map(name => join(dir, name)).find(existsSync)
    if (!file) return []
    const program = parse(magicast, readFileSync(file, 'utf-8'))
    return [typeof program === 'string' ? null : exportedObject((program as { program?: Node }).program ?? program) ?? null]
  })
}

/**
 * `legal-details`, under `--prod`: who runs the app and how to reach them,
 * for the packaged legal pages it serves. A page leaves out what app.config
 * doesn't set, and says so in development only. A page turned off, or
 * replaced by the app's own at the same path, asks for nothing. Nothing when
 * a config does not load.
 */
export async function legalDetailsFindings(appConfig: () => Promise<AppConfig | null>): Promise<PreflightFinding[]> {
  const config = await appConfig()
  if (!config) return []
  const { pages } = pathsSourceOf(config)
  const srcDirs = brandSourceDirs(config as never)
  const replaced = (path: string) => srcDirs.some(dir => [`${path}.vue`, join(path, 'index.vue')].some(file => existsSync(join(dir, 'pages', file))))
  const served = LEGAL_PAGE_KEYS.filter(key => !isPageOff(pages, key) && !replaced(resolvePagePath(pages, key)))
  const needed = [...new Set(served.flatMap(key => neededLegalKeys(key, !isPageOff(pages, 'report'))))]
  if (needed.length === 0) return []
  const configs = appConfigs(await import('magicast'), srcDirs)
  if (configs.includes(null)) return []
  const missing = needed.filter(key => !configs.some(exported => sets(exported ?? undefined, ['backend', 'legal', ...key.split('.')])))
  if (missing.length === 0) return [finding('legal-details', 'pass', 'The legal pages say who runs the app and how to reach them.')]
  const reports = missing.some(key => key.startsWith('contactPoints.'))
  return [finding(
    'legal-details',
    'warn',
    `The legal pages leave out what app.config doesn't set: ${missing.map(key => `backend.legal.${key}`).join(', ')}.`,
    `Set ${missing.length === 1 ? 'it' : 'them'} in app.config.${reports ? ' The contact points are for an app where people publish content: if yours is none, turn the report page off with `backend.pages.report: false`.' : ''}`,
  )]
}
