import { existsSync } from 'node:fs'
import { resolveModule } from '@nuxt/kit'

// What every capability file of the registry shares.

/** An auto-import of the package's own: its name, and its file from src/, as the module's resolver takes it. */
export interface Composable {
  name: string
  from: string
}

/** A path with `/` separators, the way kit's resolver registers them on every platform. */
export const slashed = (path: string): string => path.replaceAll('\\', '/')

/**
 * One of the base module's runtime files, by its package export (resolved
 * with ESM conditions like the server runtime below). `undefined` when it is
 * not on disk.
 */
export function resolveBaseRuntime(specifier: string): string | undefined {
  try {
    const exported = resolveModule(specifier, { url: new URL(import.meta.url) })
    return existsSync(exported) ? exported : undefined
  }
  catch {
    return undefined
  }
}

/**
 * The base module's `better-auth/server` runtime file, which the
 * `backendAuth` server auto-import wraps: its `./better-auth/server` export (resolved
 * with ESM conditions, since that subpath exports `import`/`types` only and
 * `require.resolve` cannot see it). `undefined` when it is not on disk.
 */
export function resolveBaseServerRuntime(): string | undefined {
  return resolveBaseRuntime('nuxt-convex-module/better-auth/server')
}
