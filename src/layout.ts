/**
 * Which layout an app's functions directory is on: 0.6's file per domain, or
 * 0.7.0's `backend.ts`. The module, `init`, `doctor --fix` and `upgrade` all
 * ask; `upgrade` moves an app from one to the other (src/cli/upgrade/layout.ts).
 */
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { BACKEND_FILE } from './backend-file'
import { resolveFunctionsDir } from './functions-dir'
import { readTextIfPresent } from './source-text'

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

/** What a file imports from the package: the names between the braces. */
const PACKAGE_IMPORTS = /\bimport\s*\{([^}]*)\}\s*from\s*['"]nuxt-backend(?:\/[\w.-]+)?['"]/g

/** The functions 0.6's wiring files called, none of which 0.7.0 has. */
const SETUP_0_6 = /\b(?:setup[A-Z]\w*|createFunctions|defineJobQueue)\b/

/**
 * The 0.6 files still in the functions directory, relative to the app root:
 * its three generated files, and each file that imports one of the
 * functions 0.6 wired a domain with, whatever its name. A name says
 * nothing: a Convex Auth app has its own `auth.ts`, and a 0.7 app may keep
 * an `account.ts` or a `jobs.ts` of its own. None in a Convex Auth app.
 */
export function leftoverFiles(rootDir: string): string[] {
  const functionsDir = resolveFunctionsDir(rootDir)
  const path = join(rootDir, functionsDir)
  if (runsConvexAuth(rootDir) || !existsSync(path)) return []
  return readdirSync(path).filter(file => GENERATED_0_6.has(file) || (file.endsWith('.ts') && [...(readTextIfPresent(join(path, file)) ?? '').matchAll(PACKAGE_IMPORTS)].some(([, names]) => SETUP_0_6.test(names!)))).sort().map(file => `${functionsDir}/${file}`)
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
