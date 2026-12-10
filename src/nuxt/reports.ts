import type { Nuxt } from '@nuxt/schema'
import { backendFileOf, setsOption } from '../backend-file'

/**
 * Whether the app turns content duties on: `defineBackend({ admin: { reports } })`
 * in `backend/backend.ts`. Read once at build.
 */
export async function definesReports(rootDir: string): Promise<boolean> {
  return setsOption(await backendFileOf(rootDir), 'admin.reports') !== false
}

/** Publish whether the app has content duties on: the admin console shows its Reports tab only then. */
export async function registerReports(nuxt: Nuxt): Promise<void> {
  const runtimeConfig = nuxt.options.runtimeConfig
  runtimeConfig.public.backend = {
    ...(runtimeConfig.public.backend as Record<string, unknown> | undefined),
    reports: await definesReports(nuxt.options.rootDir),
  } as unknown as typeof runtimeConfig.public.backend
}
