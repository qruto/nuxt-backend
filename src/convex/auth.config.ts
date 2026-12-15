import { getAuthConfigProvider } from '@convex-dev/better-auth/auth-config'
import type { AuthConfig } from 'convex/server'
import { type BackendPaths, resolveBackendPaths } from './core/paths.js'

export type { BackendPaths } from './core/paths.js'

/** Where the backend's tokens come from. */
export interface AuthConfigOptions {
  /**
   * The app's paths, `config.paths` of the `config.generated.ts` the Nuxt module writes:
   * `auth`, where the token signer's JWKS is served, is the one read
   * here. Default `/api/auth`.
   */
  paths?: Partial<BackendPaths>
  /** A static JWKS, for a deployment that sets its signing keys itself instead of storing them. */
  jwks?: string
}

/**
 * The Convex auth config that trusts the backend's tokens: the session JWTs
 * the `backend` component signs, verified against its JWKS on the
 * deployment's site URL, under the auth route nuxt.config names
 * (`backend.pages.auth`). The managed `backend/auth.config.ts` hands it the
 * generated config, whose paths name that route.
 *
 * @example
 * ```ts [backend/auth.config.ts]
 * import { defineAuthConfig } from 'nuxt-backend/auth.config'
 * import { config } from './config.generated'
 *
 * export default defineAuthConfig(config)
 * ```
 *
 * @param config - The generated `config`; `jwks` beside it pins the signing keys.
 */
export function defineAuthConfig(config: AuthConfigOptions = {}): AuthConfig {
  return {
    providers: [
      getAuthConfigProvider({
        basePath: resolveBackendPaths(config.paths, 'defineAuthConfig').auth,
        jwks: config.jwks,
      }),
    ],
  }
}

export default defineAuthConfig()
