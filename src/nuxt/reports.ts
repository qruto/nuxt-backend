import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Nuxt } from '@nuxt/schema'
import { resolveFunctionsDir } from '../aliases'
import { backendFileOf, setsOption } from '../backend-file'
import { usesScaffoldedLayout } from '../layout'

/** `setupAdmin(components, { … reports: { … } })`: the option, as the source names it. */
const REPORTS_OPTION = /\breports\s*:\s*\{/

/**
 * Whether the app turns content duties on: `defineBackend({ admin: { reports } })`
 * in `backend/backend.ts`; in an app laid out as 0.6 scaffolded it,
 * `reports` passed to `setupAdmin` in `admin.ts`, which exports the
 * Reports tab's functions. Read once at build.
 */
export async function definesReports(rootDir: string): Promise<boolean> {
  if (!usesScaffoldedLayout(rootDir)) return setsOption(await backendFileOf(rootDir), 'admin.reports') !== false
  const file = join(rootDir, resolveFunctionsDir(rootDir), 'admin.ts')
  if (!existsSync(file)) return false
  const code = readFileSync(file, 'utf8')
  return code.includes('setupAdmin') && REPORTS_OPTION.test(code)
}

/** Publish whether the app has content duties on: the admin console shows its Reports tab only then. */
export async function registerReports(nuxt: Nuxt): Promise<void> {
  const runtimeConfig = nuxt.options.runtimeConfig
  runtimeConfig.public.backend = {
    ...(runtimeConfig.public.backend as Record<string, unknown> | undefined),
    reports: await definesReports(nuxt.options.rootDir),
  } as unknown as typeof runtimeConfig.public.backend
}
