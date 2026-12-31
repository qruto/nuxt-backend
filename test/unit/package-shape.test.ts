import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { BACKEND_FILE_TEMPLATES } from '../../src/templates'
import { readConvexConfig } from '../../src/convex-config'

const packageJsonPath = fileURLToPath(new URL('../../package.json', import.meta.url))
const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf-8')) as {
  exports: Record<string, unknown>
}

describe('package exports', () => {
  it('exposes the all-in-one backend component through neutral subpaths', () => {
    expect(packageJson.exports).toHaveProperty('./auth')
    expect(packageJson.exports).toHaveProperty('./convex.config')
    // The component template (and every @convex-dev component) exports the
    // required component entries both extensionless and `.js`-suffixed — the
    // suffixed form is the historically documented Convex import style and
    // what NodeNext-resolution consumers write. Both must resolve identically.
    expect(packageJson.exports['./convex.config.js'])
      .toEqual(packageJson.exports['./convex.config'])
    expect(packageJson.exports).toHaveProperty('./_generated/component')
    expect(packageJson.exports['./_generated/component.js'])
      .toEqual(packageJson.exports['./_generated/component'])
    // The component's schema and function modules are not entry points: the
    // app mounts the packaged component and reaches it as `components.backend`.
    for (const key of Object.keys(packageJson.exports)) {
      expect(key, `component internals exported as ${key}`).not.toMatch(/^\.\/component\//)
    }
    expect(packageJson.exports).toHaveProperty('./auth.config')
    expect(packageJson.exports).toHaveProperty('./billing')
    expect(packageJson.exports).toHaveProperty('./email')
    expect(packageJson.exports).toHaveProperty('./test')
    // The brand-named `./convex/*` subpaths are gone — the public surface is
    // service-neutral. `./convex.config` is not one of them: it is the
    // platform's own entry-point name, the one every Convex component exports.
    for (const key of Object.keys(packageJson.exports)) {
      expect(key, `brand-named export subpath ${key}`).not.toMatch(/^\.\/convex\//)
    }
    expect(packageJson.exports).not.toHaveProperty('./client')
    expect(packageJson.exports).not.toHaveProperty('./auth-config')
    expect(packageJson.exports).not.toHaveProperty('./react')
  })

  it('ships built convex runtime entrypoints from dist instead of src', () => {
    expect(packageJson.exports['./auth']).toEqual({
      types: './dist/convex/entries/auth.d.ts',
      default: './dist/convex/entries/auth.js',
    })
    expect(packageJson.exports['./convex.config']).toEqual({
      types: './dist/convex/components/backend/convex.config.d.ts',
      default: './dist/convex/components/backend/convex.config.js',
    })
    expect(packageJson.exports['./auth.config']).toEqual({
      types: './dist/convex/auth.config.d.ts',
      default: './dist/convex/auth.config.js',
    })
  })
})

describe('scaffold templates', () => {
  it('scaffolds Convex root files from the clean package entrypoints', () => {
    // The default scaffold is the explicit app definition: the component
    // imported and mounted in the root file. A helper
    // that reaches the `convex.config` imports through an intermediate
    // module — or a loop of `use` calls — crashes the push on current Convex
    // backends (start_push 500), so the scaffold must stay unrolled.
    const config = BACKEND_FILE_TEMPLATES['convex.config.ts']!
    // The three root files are the package's own, each opening with its marker.
    for (const file of ['convex.config.ts', 'auth.config.ts', 'http.ts']) expect(BACKEND_FILE_TEMPLATES[file], file).toMatch(/^\/\/ nuxt-backend: managed [0-9a-f]{12}\n/)
    expect(config).toContain(`import { defineApp } from 'convex/server'`)
    expect(config).toContain(`import { env, forwardEnv } from 'nuxt-backend/app'`)
    expect(config).toContain(`import backend from 'nuxt-backend/convex.config'`)
    expect(config).toContain(`const app = defineApp({ env })`)
    // The deployment's values reach the component through the package's own forwarding.
    expect(config).toContain(`app.use(backend, { env: forwardEnv(app.env) })`)
    // Nothing else is the app's to mount: what the package runs on is nested in its component.
    expect(config.match(/app\.use\(/g)).toHaveLength(1)
    expect(config).toContain(`export default app`)
    expect(config).not.toContain('defineBackendApp')
    expect(config).not.toMatch(/for \(|\.forEach\(/)
    // The routes are the package's; backend.ts is imported first, so the backend is defined when they mount.
    expect(BACKEND_FILE_TEMPLATES['http.ts']).toContain(`import './backend'\n\nexport { default } from 'nuxt-backend/http'`)
    // The auth route comes from nuxt.config, through the generated config file.
    expect(BACKEND_FILE_TEMPLATES['auth.config.ts']).toContain(`import { defineAuthConfig } from 'nuxt-backend/auth.config'`)
    expect(BACKEND_FILE_TEMPLATES['auth.config.ts']).toContain(`import { config } from './config.generated'`)
    expect(BACKEND_FILE_TEMPLATES['auth.config.ts']).toContain(`export default defineAuthConfig(config)`)
    // backend.ts is the app's own: every packaged function, and the one call that configures them.
    const backend = BACKEND_FILE_TEMPLATES['backend.ts']!
    expect(backend).toContain(`import { defineBackend } from 'nuxt-backend/server'`)
    expect(backend).toContain(`export * from 'nuxt-backend/api'`)
    expect(backend).toContain(`export const backend = defineBackend(config)`)
    expect(backend).not.toContain('createAuthOptions')
  })
})

describe('the Panels template', () => {
  it('mounts the package\'s component, and the optional ones its features run on', async () => {
    const { mounts, missing } = await readConvexConfig(fileURLToPath(new URL('../../templates/panels', import.meta.url)))
    expect(missing).toEqual([])
    expect(mounts.map(mount => mount.name)).toEqual(['backend', 'agent', 'rag', 'presence', 'shardedCounter'])
  })
})
