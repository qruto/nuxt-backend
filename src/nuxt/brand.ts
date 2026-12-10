import { resolve } from 'node:path'
import type { Nuxt } from '@nuxt/schema'
import { appBrandOf } from '../brand-file'
import { packageDir } from '../dirs'

/**
 * Run `sync` once the modules are done, and in dev again whenever a script
 * changes (app.config itself, or a copy file it imports): how the module
 * keeps a generated file of the functions directory in step with the app's
 * config. Never under a test runner, nor in this package's own root.
 */
export function syncOnConfigChange(nuxt: Nuxt, sync: () => Promise<void>): void {
  if (nuxt.options.test || resolve(nuxt.options.rootDir) === resolve(packageDir)) return
  nuxt.hook('modules:done', sync)
  nuxt.hook('builder:watch', async (_event, path) => {
    if (/\.[mc]?[jt]s$/.test(path) && !/\.generated\.ts$/.test(path)) await sync()
  })
}

/**
 * The path of the brand's logo when the app serves it itself (`/logo.png`),
 * without its query or fragment; `null` for no logo, or one on another
 * host. Email clients and link unfurls load it from other sites.
 */
export function brandLogoPath(logo: string | undefined): string | null {
  if (!logo || !logo.startsWith('/') || logo.startsWith('//')) return null
  const path = logo.split(/[?#]/, 1)[0]!
  return path.length > 1 ? path : null
}

/** The app's own brand logo path, read from its `app.config` files ({@link brandLogoPath}). */
export async function appBrandLogoPath(nuxt: Pick<Nuxt, 'options'>): Promise<string | null> {
  return brandLogoPath((await appBrandOf(nuxt.options as never))?.logo)
}
