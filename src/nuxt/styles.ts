import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { addVitePlugin, type Resolver } from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'
import type { BuildCapabilities } from './capabilities'
import { UI_ENTRIES, UI_INTERNALS, UI_SHARED_STYLES, uiPath, type UiCapability } from '../ui/registry'

// The package's stylesheets. The tokens and the shared rules load globally,
// first in line; every other stylesheet belongs to one `.vue` file, which
// loads it with `<style src>`, so it travels in that component's chunk and a
// page carries only the rules of what it renders. A part the app swapped is
// never imported, so its rules never load. Every rule sits inside
// `@layer nuxt-backend`, so any rule of the app's wins. A Vite plugin empties
// the stylesheets of the capabilities the app does not use, and every one
// with `css: false`.

/**
 * The capabilities whose stylesheets load, from the build's one answer
 * (src/nuxt/capabilities.ts): every app signs in, and billing and
 * notifications load with their domains.
 *
 * @internal
 */
export function styledCapabilities(capabilities: BuildCapabilities): Set<UiCapability> {
  const styled = new Set<UiCapability>(['auth'])
  if (capabilities.billing) styled.add('billing')
  if (capabilities.notifications) styled.add('notifications')
  return styled
}

/** Each packaged file's capability, by its path under the runtime folder without the extension. */
const CAPABILITIES = new Map([...UI_ENTRIES, ...UI_INTERNALS].map(entry => [uiPath(entry), entry.capability]))

const slashed = (path: string) => path.replaceAll('\\', '/')

/**
 * Whether the build drops a module: a stylesheet under the runtime folder
 * (a `.css` file, or a `.vue` file's style block) of a capability not in
 * `styled`, or any of them when `styled` is `false` (`css: false`). A
 * stylesheet with no row of its own (the admin family's) goes only with
 * `css: false`. Separators are read alike, and on Windows, where one file
 * may arrive as `C:/App` and `c:/app`, letter case too (`ignoreCase`).
 *
 * @internal
 */
export function dropsStylesheet(runtimeDirs: readonly string[], styled: ReadonlySet<UiCapability> | false, ignoreCase = process.platform === 'win32'): (id: string) => boolean {
  const folded = (path: string) => ignoreCase ? path.toLowerCase() : path
  const roots = runtimeDirs.map(dir => folded(`${slashed(dir).replace(/\/$/, '')}/`))
  const capabilities = ignoreCase ? new Map([...CAPABILITIES].map(([file, capability]) => [file.toLowerCase(), capability])) : CAPABILITIES
  return (id) => {
    const [raw = '', query = ''] = slashed(id).split('?')
    const path = folded(raw)
    const root = roots.find(candidate => path.startsWith(candidate))
    if (!root) return false
    if (!path.endsWith('.css') && !(path.endsWith('.vue') && /(?:^|&)type=style(?:&|$)/.test(query))) return false
    if (styled === false) return true
    const capability = capabilities.get(path.slice(root.length).replace(/\.(?:css|vue)$/, ''))
    return capability !== undefined && !styled.has(capability)
  }
}

/**
 * Load the tokens and the shared rules ahead of the app's own CSS, and empty
 * the stylesheets the app does not use: those of an undetected capability,
 * and every one with `css: false`, in the client and the server build alike.
 */
export function registerStyles(css: boolean | undefined, capabilities: BuildCapabilities, resolver: Resolver, nuxt: Nuxt): void {
  const runtimeDir = resolver.resolve('./runtime')
  // A linked package: Vite names its modules by their real path.
  const real = existsSync(runtimeDir) ? realpathSync(runtimeDir) : runtimeDir
  const drops = dropsStylesheet([...new Set([runtimeDir, real])], css === false ? false : styledCapabilities(capabilities))
  // Before Vite's CSS plugin compiles it, so an emptied stylesheet leaves nothing behind.
  addVitePlugin({
    name: 'nuxt-backend:styles',
    enforce: 'pre',
    transform(_code, id) {
      if (drops(id)) return { code: '', map: null }
    },
  })
  if (css === false) return
  nuxt.options.css.unshift(...UI_SHARED_STYLES.map(style => join(runtimeDir, style.file)))
}
