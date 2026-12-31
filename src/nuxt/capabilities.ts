import { existsSync, readdirSync, watch } from 'node:fs'
import { join } from 'node:path'
import type { Nuxt } from '@nuxt/schema'
import { generatedModules } from '../aliases'
import { BACKEND_FILE, backendFileOf, readBackendFile, setsOption } from '../backend-file'
import { resolveFunctionsDir } from '../functions-dir'
import { PROVIDE_API_TEMPLATE } from './registry/data'

/**
 * Which of the app's domains exist, as the build reads them: the one answer
 * the client plugins, the stylesheets and the admin console's tabs are
 * gated on. Published as `runtimeConfig.public.backend.capabilities`.
 */
export interface BuildCapabilities {
  /** `defineBackend` has a `billing` key, or options the build cannot read. */
  billing: boolean
  /** The app has a `backend.ts`: notifications come with every backend. */
  notifications: boolean
  /** `defineBackend` sets `admin.reports`, or options the build cannot read: the Reports tab. */
  reports: boolean
  /** `defineBackend` turns `billing.lifecycle.cancelPage` on, or options the build cannot read: the `cancel` page. */
  cancelPage: boolean
  /** The functions directory has a `jobs` module: the Queue tab. */
  jobs: boolean
  /** `defineBackend` has an `agents` key, or options the build cannot read: people connect their AI assistants. */
  agents: boolean
  /** The versions of the API that other programs call, `v1` for the file `v1.ts`: none unless `defineBackend` has an `apiKeys` key, or options the build cannot read. */
  api: string[]
}

/** A file whose endpoints are one version of the API. */
const API_FILE = /^(v\d{1,4})\.ts$/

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
  const issuesKeys = hasBackend && setsOption(file, 'apiKeys') !== false
  return {
    billing: hasBackend && setsOption(file, 'billing') !== false,
    notifications: hasBackend,
    reports: hasBackend && setsOption(file, 'admin.reports') !== false,
    cancelPage: hasBackend && setsOption(file, 'billing.lifecycle.cancelPage') !== false,
    jobs: modules ? modules.includes('jobs') : existsSync(join(rootDir, functionsDir, 'jobs.ts')),
    agents: hasBackend && setsOption(file, 'agents') !== false,
    api: issuesKeys ? readdirSync(join(rootDir, functionsDir)).flatMap(name => API_FILE.exec(name)?.[1] ?? []).sort() : [],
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
  if (nuxt.options.dev && !nuxt.options.test) void answer.then(first => followBackendFile(nuxt, first))
  return answer
}

/**
 * Follow `backend.ts` and the API's files in development, which Nuxt does
 * not watch: it watches the app's files only. A save that turns a domain on
 * or off restarts the dev server, since the pages, plugins, styles and
 * routes of a domain are decided at startup. Any other re-renders the plugin that maps the packaged
 * namespaces, whose keys (`referrals`, `ai`, `presence`) the file sets too.
 * A file that does not parse says nothing yet: the next save is read.
 */
function followBackendFile(nuxt: Nuxt, first: BuildCapabilities): void {
  const { rootDir } = nuxt.options
  const functionsDir = join(rootDir, resolveFunctionsDir(rootDir))
  if (!existsSync(functionsDir)) return
  const read = async (): Promise<void> => {
    const file = await readBackendFile(rootDir)
    if (file && 'unreadable' in file) return
    const now = await detectCapabilities(rootDir)
    if (JSON.stringify(now) !== JSON.stringify(first)) await nuxt.callHook('restart')
    else await nuxt.callHook('builder:generateApp', { filter: template => template.filename === PROVIDE_API_TEMPLATE })
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const watcher = watch(functionsDir, (_event, name) => {
    if (name !== BACKEND_FILE && !API_FILE.test(name ?? '')) return
    clearTimeout(timer)
    // An editor writes a file in more than one step.
    timer = setTimeout(() => void read(), 200)
  })
  // A directory that goes away ends the watch, not the dev server.
  watcher.on('error', () => watcher.close())
  nuxt.hook('close', () => {
    clearTimeout(timer)
    watcher.close()
  })
}
