import { httpRouter, type HttpRouter } from 'convex/server'
import { useBackend } from './core/registry.js'

/**
 * The router of an app `defineBackend` wires: the auth routes, the billing
 * and email webhooks, the AI stream, the file route and the health, mounted
 * from the instance in `backend/backend.ts`. The managed `backend/http.ts`
 * exports it as it is.
 *
 * The routes are mounted when Convex first reads them, not when this module
 * loads: it is loaded before `backend.ts` has run.
 *
 * @example
 * ```ts [backend/http.ts]
 * import './backend'
 *
 * export { default } from 'nuxt-backend/http'
 * ```
 */
const packaged = packagedRouter()

/** A router that mounts the instance's routes at its first read. */
function packagedRouter(): HttpRouter {
  const http = httpRouter()
  const { getRoutes, lookup } = http
  let mounted = false
  let failure: Error | undefined
  const mount = (): void => {
    // True from the moment mounting starts: a part that reads the router while it mounts sees the routes so far.
    if (mounted) return
    if (failure) throw failure
    // Throws before anything is mounted when no instance exists yet, so the next read tries again.
    const { registerRoutes } = useBackend('nuxt-backend/http')
    mounted = true
    try {
      registerRoutes(http)
    }
    catch (error) {
      // Half the routes are on the router: a second attempt would trip over them, so every read fails the same way.
      failure = error instanceof Error ? error : new Error(String(error))
      mounted = false
      throw failure
    }
  }
  // Convex lists a deployment's routes with `getRoutes` and answers a request through `lookup`.
  http.getRoutes = () => {
    mount()
    return getRoutes()
  }
  http.lookup = (path, method) => {
    mount()
    return lookup(path, method)
  }
  return http
}

export default packaged
