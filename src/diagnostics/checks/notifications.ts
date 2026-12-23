import type { AppConfig } from '../context'
import { join } from 'node:path'
import type { PreflightFinding } from '../findings'
import { pathsSourceOf } from '../../paths-file'
import { appBrandOf } from '../../brand-file'
import { installableFinding, type InstallableOptions } from '../../installable'

/** The installable app's check, from nuxt.config's public directory, modules and `installable` option and app.config's brand; nothing when nuxt.config does not load. */
export async function installableFindings(rootDir: string, appConfig: () => Promise<AppConfig | null>, { wanted, pushKeys }: { wanted: boolean, pushKeys: boolean }): Promise<PreflightFinding[]> {
  const config = wanted ? await appConfig() : null
  if (!config) return []
  const modules = (config.modules ?? []).flatMap((entry) => {
    const name = Array.isArray(entry) ? entry[0] : entry
    return typeof name === 'string' ? [name] : []
  })
  const publicDir = join(rootDir, (config as { dir?: { public?: string } }).dir?.public ?? 'public')
  const options = (pathsSourceOf(config) as { installable?: InstallableOptions | false }).installable
  const links = (config as { app?: { head?: { link?: unknown[] } } }).app?.head?.link ?? []
  return installableFinding(publicDir, await appBrandOf(config as never), { modules, pushKeys, options, links })
}
