import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Resolver } from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'
import { resolveFunctionsDir } from '../aliases'
import { BACKEND_FILE, backendFileOf, setsOption } from '../backend-file'
import { usesScaffoldedLayout } from '../layout'
import { UI_ENTRIES, UI_INTERNALS, UI_SHARED_STYLES, uiPath, type UiCapability } from '../ui/registry'

// The package's stylesheets: the tokens, the shared rules, then one file per
// component and part (src/ui/registry.ts), each inside `@layer nuxt-backend`
// so any rule of the app's wins. Only the capabilities the app uses load
// their files, a part the app swapped loads none, and `css: false` loads
// nothing at all.

/**
 * The capabilities whose stylesheets load, as the build sees the app: every
 * app signs in and notifies, and billing is the app's once
 * `backend/backend.ts` sets `defineBackend`'s `billing` key (or cannot be
 * read, where loading too much beats an unstyled pricing table). In an app
 * laid out as 0.6 scaffolded it, a capability is its file
 * (`backend/billing.ts`, `backend/notifications.ts`).
 *
 * @internal
 */
export async function styledCapabilities(rootDir: string): Promise<Set<UiCapability>> {
  const capabilities = new Set<UiCapability>(['auth'])
  if (!usesScaffoldedLayout(rootDir)) {
    // No backend yet: the sign-in pages are all there is to style.
    if (!existsSync(join(rootDir, resolveFunctionsDir(rootDir), BACKEND_FILE))) return capabilities
    const file = await backendFileOf(rootDir)
    if (!file?.options || setsOption(file, 'billing')) capabilities.add('billing')
    return capabilities.add('notifications')
  }
  const functionsDir = join(rootDir, resolveFunctionsDir(rootDir))
  if (['billing.ts', 'billing.js'].some(file => existsSync(join(functionsDir, file)))) capabilities.add('billing')
  if (['notifications.ts', 'notifications.js'].some(file => existsSync(join(functionsDir, file)))) capabilities.add('notifications')
  return capabilities
}

/**
 * The stylesheets to load, by path under the runtime folder
 * (`core/components/tokens.css`, `billing/components/PricingPlanCard.css`), each with the registered
 * name it styles (shared ones have none). Only files that exist: a part with
 * no rules of its own has no stylesheet.
 *
 * @internal
 */
export function packageStylesheets(runtimeDir: string, capabilities: ReadonlySet<UiCapability>): Array<{ file: string, name?: string }> {
  const shared = UI_SHARED_STYLES.filter(style => capabilities.has(style.capability)).map(style => ({ file: style.file }))
  const own = [...UI_ENTRIES, ...UI_INTERNALS]
    .filter(entry => capabilities.has(entry.capability))
    .map(entry => ({ file: `${uiPath(entry)}.css`, name: entry.kind === 'internal' ? undefined : entry.name }))
  return [...shared, ...own].filter(style => existsSync(join(runtimeDir, style.file)))
}

/**
 * Add the package's stylesheets ahead of the app's own CSS, unless
 * `css: false`. Once the components resolve, a registered name the app
 * replaced with a component of its own (a swapped or ejected part) drops
 * its packaged stylesheet: the app's file styles it, and an ejected copy
 * brings its own.
 */
export async function registerStyles(css: boolean | undefined, resolver: Resolver, nuxt: Nuxt): Promise<void> {
  if (css === false) return
  const runtimeDir = resolver.resolve('./runtime')
  const styles = packageStylesheets(runtimeDir, await styledCapabilities(nuxt.options.rootDir))
  const paths = new Map(styles.map(style => [join(runtimeDir, style.file), style.name]))
  nuxt.options.css.unshift(...paths.keys())
  nuxt.hook('components:extend', (components) => {
    const ours = runtimeDir.replaceAll('\\', '/')
    const replaced = new Set(components
      .filter(component => !component.filePath.replaceAll('\\', '/').startsWith(ours) && !component.filePath.includes('nuxt-backend/lazy/'))
      .map(component => component.pascalName))
    const dropped = [...paths].filter(([, name]) => name !== undefined && replaced.has(name)).map(([path]) => path)
    if (dropped.length) nuxt.options.css = nuxt.options.css.filter(path => !dropped.includes(path))
  })
}
