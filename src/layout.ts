/**
 * Which layout an app's functions directory is on: 0.6's file per domain, or
 * 0.7.0's `backend.ts`. The module, `init`, `doctor --fix` and `upgrade` all
 * ask; `upgrade` moves an app from one to the other (src/cli/upgrade/layout.ts).
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { BACKEND_FILE } from './backend-file'
import { resolveFunctionsDir } from './functions-dir'
import { readTextIfPresent } from './source-text'

/**
 * 0.6's files whose functions and options now come through `backend.ts`:
 * each domain's setup file, the builders, the rate limiter, and the three
 * generated files `config.generated.ts` replaces.
 */
export const REPLACED_FILES = [
  'auth.ts', 'account.ts', 'admin.ts', 'ai.ts', 'audit.ts', 'billing.ts', 'email.ts', 'flags.ts', 'notifications.ts', 'workflows.ts',
  'webhooks.ts', 'functions.ts', 'rateLimiter.ts', 'paths.generated.ts', 'brand.generated.ts', 'labels.generated.ts',
] as const

/** Convex Auth's component, as `convex.config.ts` imports it: a Better Auth backend never mounts it. */
const CONVEX_AUTH_COMPONENT = /\bfrom\s*['"]@convex-dev\/auth\/convex\.config['"]/

/**
 * Whether the functions directory runs Convex Auth: its `convex.config.ts`
 * mounts Convex Auth's component. Such a backend is the app's own, so no
 * command writes the package's files into it (they are Better Auth's) or
 * takes it for a 0.6 app, whatever files it has.
 */
export function runsConvexAuth(rootDir: string): boolean {
  return CONVEX_AUTH_COMPONENT.test(readTextIfPresent(join(rootDir, resolveFunctionsDir(rootDir), 'convex.config.ts')) ?? '')
}

/** The files only 0.6's module wrote, from nuxt.config and app.config. */
const GENERATED_0_6 = new Set<string>(['paths.generated.ts', 'brand.generated.ts', 'labels.generated.ts'])

/** An import from the package, as 0.6's setup files all made: `from 'nuxt-backend/auth'`. */
const PACKAGE_IMPORT = /\bfrom\s*['"]nuxt-backend(?:\/[\w.-]+)?['"]/

/**
 * The 0.6 files still in the functions directory, relative to the app root:
 * each of 0.6's names that holds a file only 0.6 wrote, one of its
 * generated files or a file that imports from the package. The names alone
 * say nothing: a Convex Auth app has its own `auth.ts`, and any Convex app
 * may have a `functions.ts`. None in a Convex Auth app.
 */
export function leftoverFiles(rootDir: string): string[] {
  if (runsConvexAuth(rootDir)) return []
  const functionsDir = resolveFunctionsDir(rootDir)
  return REPLACED_FILES.filter((file) => {
    const path = join(rootDir, functionsDir, file)
    return GENERATED_0_6.has(file) ? existsSync(path) : PACKAGE_IMPORT.test(readTextIfPresent(path) ?? '')
  }).map(file => `${functionsDir}/${file}`)
}

/**
 * Whether the app is still laid out as 0.6 scaffolded it: a 0.6 file
 * ({@link leftoverFiles}) beside no `backend.ts`. `upgrade` moves such an app; `init` and
 * `doctor --fix` leave its functions directory alone and point there. A new
 * app has none of them, and is on the 0.7 layout from its first file.
 */
export function onLayout06(rootDir: string): boolean {
  return !existsSync(join(rootDir, resolveFunctionsDir(rootDir), BACKEND_FILE)) && leftoverFiles(rootDir).length > 0
}
