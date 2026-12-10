/**
 * The one check of which layout an app's functions directory has, and what
 * hangs on the answer.
 *
 * 0.7.0 has one layout: `backend/backend.ts` calls `defineBackend` and
 * re-exports `nuxt-backend/api`, so every packaged function is deployed as
 * `backend:<name>`. 0.6 scaffolded one file per domain (`billing.ts`,
 * `email.ts`, …), each deployed under its own module (`billing:<name>`).
 * `init`, `dev` and `upgrade` write only the first; the second is still how
 * this repository's website, Panels and examples are laid out, so the CLI,
 * the DevTools and `doctor` keep addressing it here.
 *
 * Everything in this file goes with the scaffolded layout: delete it, and
 * every caller's second branch, once those apps have moved.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import dedent from 'dedent'
import { resolveFunctionsDir } from './functions-dir'

/** The module every packaged function is deployed under. */
export const BACKEND_MODULE = 'backend'

/**
 * Whether the app is laid out as 0.6 scaffolded it: an `auth.ts` beside no
 * `backend.ts`. An app with neither is a new one, and is on the 0.7 layout
 * from its first file.
 */
export function usesScaffoldedLayout(rootDir: string): boolean {
  const functionsDir = join(rootDir, resolveFunctionsDir(rootDir))
  return !existsSync(join(functionsDir, `${BACKEND_MODULE}.ts`)) && existsSync(join(functionsDir, 'auth.ts'))
}

/**
 * A packaged function's path on the app's deployment, as `convex run` and a
 * function spec name it: `backend:<name>`, or `<module>:<name>` in the
 * scaffolded layout, where `module` is the 0.6 file that exported it.
 */
export function functionPath(rootDir: string, module: string, name: string): string {
  return `${usesScaffoldedLayout(rootDir) ? module : BACKEND_MODULE}:${name}`
}

/**
 * One of two values by the app's layout: `current` on the 0.7 layout,
 * `scaffolded` in an app laid out as 0.6 scaffolded it. For a message that
 * names a file or says where a function is exported.
 */
export function byLayout<T>(rootDir: string, current: T, scaffolded: T): T {
  return usesScaffoldedLayout(rootDir) ? scaffolded : current
}

/** `backend.ts` in the app's functions directory, as a message names it: `backend/backend.ts`, or the directory `convex.json` names. */
export function backendFileName(rootDir: string): string {
  return `${resolveFunctionsDir(rootDir)}/${BACKEND_MODULE}.ts`
}

/** What a deployment that lacks a packaged function is missing on the 0.7 layout, for a message: the star of `backend.ts`, pushed. */
export function keepTheStar(rootDir: string): string {
  return `${backendFileName(rootDir)} must keep \`export * from 'nuxt-backend/api'\`, which exports it; then push the backend (npx nuxt-backend dev, or deploy)`
}

/**
 * 0.6's `convex.config.ts` and `http.ts`, which `doctor` measures a
 * scaffolded app's own two files against (src/convex-config.ts): the mounts,
 * the env names forwarded to the component, and the route groups.
 */
export const SCAFFOLDED_REFERENCE: Readonly<Record<'convex.config.ts' | 'http.ts', string>> = {
  'convex.config.ts': dedent`
    import { defineApp } from 'convex/server'
    import { backendEnv } from 'nuxt-backend/app'
    import backend from 'nuxt-backend/convex.config'
    import persistentTextStreaming from '@convex-dev/persistent-text-streaming/convex.config'
    import polar from '@convex-dev/polar/convex.config'
    import rateLimiter from '@convex-dev/rate-limiter/convex.config'
    import shardedCounter from '@convex-dev/sharded-counter/convex.config'
    import workflow from '@convex-dev/workflow/convex.config'
    import workpool from '@convex-dev/workpool/convex.config'

    const app = defineApp({ env: backendEnv })

    app.use(backend, {
      env: {
        BACKEND_ENVIRONMENT: app.env.BACKEND_ENVIRONMENT,
        EMAIL_API_KEY: app.env.EMAIL_API_KEY,
        EMAIL_FROM: app.env.EMAIL_FROM,
        EMAIL_WEBHOOK_SECRET: app.env.EMAIL_WEBHOOK_SECRET,
        MONITORING_DSN: app.env.MONITORING_DSN,
      },
    })
    app.use(persistentTextStreaming)
    app.use(polar)
    app.use(rateLimiter)
    app.use(shardedCounter)
    app.use(workflow)
    app.use(workpool)

    export default app
    ` + '\n',
  'http.ts': dedent`
    import { registerBackendRoutes } from 'nuxt-backend/http'
    import { httpRouter } from 'convex/server'
    import { ai } from './ai'
    import { authComponent, createAuth } from './auth'
    import { billing } from './billing'
    import { email } from './email'

    const http = httpRouter()
    registerBackendRoutes(http, {
      auth: { authComponent, createAuth },
      billing,
      email,
      ai,
    })

    export default http
    ` + '\n',
}
