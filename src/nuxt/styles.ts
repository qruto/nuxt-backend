import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { addVitePlugin, type Resolver } from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'
import { resolveFunctionsDir } from '../aliases'
import { BACKEND_FILE, backendFileOf, setsOption } from '../backend-file'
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
 * The capabilities whose stylesheets load, as the build sees the app: every
 * app signs in and notifies, and billing is the app's once
 * `backend/backend.ts` sets `defineBackend`'s `billing` key (or cannot be
 * read, where loading too much beats an unstyled pricing table).
 *
 * @internal
 */
export async function styledCapabilities(rootDir: string): Promise<Set<UiCapability>> {
  const capabilities = new Set<UiCapability>(['auth'])
  // No backend yet: the sign-in pages are all there is to style.
  if (!existsSync(join(rootDir, resolveFunctionsDir(rootDir), BACKEND_FILE))) return capabilities
  const file = await backendFileOf(rootDir)
  if (setsOption(file, 'billing') !== false) capabilities.add('billing')
  return capabilities.add('notifications')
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
export async function registerStyles(css: boolean | undefined, resolver: Resolver, nuxt: Nuxt): Promise<void> {
  const runtimeDir = resolver.resolve('./runtime')
  // A linked package: Vite names its modules by their real path.
  const real = existsSync(runtimeDir) ? realpathSync(runtimeDir) : runtimeDir
  const drops = dropsStylesheet([...new Set([runtimeDir, real])], css === false ? false : await styledCapabilities(nuxt.options.rootDir))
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
