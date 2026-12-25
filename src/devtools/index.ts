import { existsSync, watch } from 'node:fs'
import { resolve } from 'node:path'
import type { Nuxt } from '@nuxt/schema'
import type { Resolver } from '@nuxt/kit'
import { registerDevtools } from './register'
import { createDevtoolsRpc } from './rpc'
import type { DevtoolsLastDoctorRun } from './info'
import { DEVTOOLS_UI_LOCAL_PORT, DEVTOOLS_UI_ROUTE, RPC_NAMESPACE, type DevtoolsDeploymentEnv, type DevtoolsServerInfo } from './rpc-types'

/** What the module hands the DevTools RPC — build-time facts, re-read live. */
export interface DevtoolsServerContext {
  rootDir: string
  functionsDir: string
  /**
   * Called per request, so findings stay live; given the last deployment env
   * read and the doctor runs since the env last changed.
   */
  getInfo(deploymentEnv: DevtoolsDeploymentEnv | null, doctor: DevtoolsLastDoctorRun | null): DevtoolsServerInfo
}

/** The dev-server facts the panel shows come from the env files and the codegen. */
const ENV_FILES = ['.env', '.env.local']
const CODEGEN_FILES = ['api.d.ts', 'api.js']

/** Call back when one of a directory's files changes: Nuxt's own watcher reports `app/` only, and never a `.d.ts`. */
function watchFiles(nuxt: Nuxt, dir: string, files: string[], onChange: () => void): void {
  try {
    const watcher = watch(dir, { persistent: false }, (_event, file) => {
      if (file && files.includes(file)) onChange()
    })
    watcher.on('error', () => watcher.close())
    nuxt.hook('close', () => watcher.close())
  }
  catch {
    // No directory yet, or no watchers left on this system: the panel still updates on its refresh button.
  }
}

/**
 * Wire the Backend panel into Nuxt DevTools (dev-only, and lazily imported):
 *
 * - serve the panel app — from `dist/devtools-client` through a dev-server
 *   handler in the published package, or proxied to the
 *   `pnpm dev:devtools-client` dev server while developing this module (the
 *   `./devtools-client` dir doesn't exist next to the stub);
 * - register its dock (the base module's Convex tab keeps the connection, the
 *   live queries and the auth state);
 * - expose the server-side RPC, and push fresh facts to an open panel when an
 *   env file or the codegen changes — live app state reaches the panel
 *   through the in-page bridge instead.
 */
export function setupDevtools(resolver: Resolver, nuxt: Nuxt, context: DevtoolsServerContext): void {
  const staticDir = resolver.resolve('./devtools-client')

  let timer: ReturnType<typeof setTimeout> | undefined
  const pushInfo = () => {
    clearTimeout(timer)
    timer = setTimeout(() => handle.broadcast.onInfo(rpc.functions.getInfo()), 300)
    timer.unref?.()
  }

  const rpc = createDevtoolsRpc({
    rootDir: context.rootDir,
    functionsDir: context.functionsDir,
    buildInfo: context.getInfo,
    onDeploymentEnvRead: pushInfo,
    onDoctorRun: pushInfo,
  })

  const handle = registerDevtools(nuxt, {
    tab: { name: 'nuxt-backend', title: 'Backend', icon: `${DEVTOOLS_UI_ROUTE}/icon.svg` },
    route: DEVTOOLS_UI_ROUTE,
    staticDir: existsSync(staticDir) ? staticDir : null,
    proxyPort: DEVTOOLS_UI_LOCAL_PORT,
    rpc: { namespace: RPC_NAMESPACE, functions: rpc.functions },
  })

  watchFiles(nuxt, context.rootDir, ENV_FILES, () => {
    rpc.invalidate()
    pushInfo()
  })
  watchFiles(nuxt, resolve(context.rootDir, context.functionsDir, '_generated'), CODEGEN_FILES, pushInfo)
}
