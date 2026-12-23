import { existsSync, watch } from 'node:fs'
import { join } from 'node:path'
import type { Nuxt } from '@nuxt/schema'
import { generatedModules } from '../aliases'
import { BACKEND_FILE, backendFileOf, setsOption } from '../backend-file'
import { resolveFunctionsDir } from '../functions-dir'

/**
 * Which of the app's domains exist, as the build reads them: the one answer
 * the client plugins, the stylesheets and the admin console's tabs are
 * gated on. Published as `runtimeConfig.public.backend.capabilities`.
 *
 * @internal
 */
export interface BuildCapabilities {
  /** `defineBackend` has a `billing` key, or options the build cannot read. */
  billing: boolean
  /** The app has a `backend.ts`: notifications come with every backend. */
  notifications: boolean
  /** `defineBackend` sets `admin.reports`, or options the build cannot read: the Reports tab. */
  reports: boolean
  /** The functions directory has a `jobs` module: the Queue tab. */
  jobs: boolean
}

const answers = new WeakMap<Nuxt, Promise<BuildCapabilities>>()

/**
 * Read the domains from what the build has, never from a file's text: the
 * `backend.ts` options as an AST (`setsOption`, where `null` reads as "maybe
 * on") and the modules codegen lists in `_generated/api.d.ts`. Before the
 * first codegen, the `jobs` module is the file of that name.
 */
export async function detectCapabilities(rootDir: string): Promise<BuildCapabilities> {
  const functionsDir = resolveFunctionsDir(rootDir)
  const hasBackend = existsSync(join(rootDir, functionsDir, BACKEND_FILE))
  const file = hasBackend ? await backendFileOf(rootDir) : null
  const modules = generatedModules(rootDir, functionsDir)
  return {
    billing: hasBackend && setsOption(file, 'billing') !== false,
    notifications: hasBackend,
    reports: hasBackend && setsOption(file, 'admin.reports') !== false,
    jobs: modules ? modules.includes('jobs') : existsSync(join(rootDir, functionsDir, 'jobs.ts')),
  }
}

/** The build's answer, read once per Nuxt instance and published to the runtime config. */
export function buildCapabilities(nuxt: Nuxt): Promise<BuildCapabilities> {
  const known = answers.get(nuxt)
  if (known) return known
  const answer = detectCapabilities(nuxt.options.rootDir).then((capabilities) => {
    const runtimeConfig = nuxt.options.runtimeConfig
    runtimeConfig.public.backend = {
      ...(runtimeConfig.public.backend as Record<string, unknown> | undefined),
      capabilities,
    } as unknown as typeof runtimeConfig.public.backend
    return capabilities
  })
  answers.set(nuxt, answer)
  if (nuxt.options.dev && !nuxt.options.test) void answer.then(first => restartOnChange(nuxt, first))
  return answer
}

/**
 * Restart the dev server when `backend.ts` turns a domain on or off: the
 * pages, plugins and styles of a domain are decided at startup, and Nuxt
 * watches the app's files only.
 */
function restartOnChange(nuxt: Nuxt, first: BuildCapabilities): void {
  const { rootDir } = nuxt.options
  const functionsDir = join(rootDir, resolveFunctionsDir(rootDir))
  if (!existsSync(functionsDir)) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const watcher = watch(functionsDir, (_event, name) => {
    if (name !== BACKEND_FILE) return
    clearTimeout(timer)
    // An editor writes a file in more than one step.
    timer = setTimeout(() => {
      void detectCapabilities(rootDir).then(now => JSON.stringify(now) === JSON.stringify(first) ? undefined : nuxt.callHook('restart'))
    }, 200)
  })
  nuxt.hook('close', () => {
    clearTimeout(timer)
    watcher.close()
  })
}
