import { join } from 'node:path'
import { resolveFunctionsDir } from './functions-dir'
import { readTextIfPresent } from './source-text'

/** Convex Auth's component, as `convex.config.ts` imports it: a Better Auth backend never mounts it. */
const CONVEX_AUTH_COMPONENT = /\bfrom\s*['"]@convex-dev\/auth\/convex\.config['"]/

/**
 * Whether the functions directory runs Convex Auth: its `convex.config.ts`
 * mounts Convex Auth's component. Such a backend is the app's own, so no
 * command writes the package's files into it, which are Better Auth's.
 */
export function runsConvexAuth(rootDir: string): boolean {
  return CONVEX_AUTH_COMPONENT.test(readTextIfPresent(join(rootDir, resolveFunctionsDir(rootDir), 'convex.config.ts')) ?? '')
}
