import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { moveManagedFiles } from '../../src/cli/upgrade/layout'
import { BACKEND_FILE_TEMPLATES } from '../../src/templates'

const packageJsonPath = fileURLToPath(new URL('../../package.json', import.meta.url))
const websiteBackendTsconfigPath = fileURLToPath(new URL('../../website/backend/tsconfig.json', import.meta.url))
const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf-8')) as {
  exports: Record<string, unknown>
}
const websiteBackendTsconfig = readFileSync(websiteBackendTsconfigPath, 'utf-8')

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
      types: './dist/convex/auth/index.d.ts',
      default: './dist/convex/auth/index.js',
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
    // The default scaffold is the explicit app definition: every component
    // imported and mounted in the root file, one `app.use` each. A helper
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
    for (const name of ['persistentTextStreaming', 'polar', 'rateLimiter', 'shardedCounter', 'workflow', 'workpool']) {
      expect(config).toContain(`import ${name} from '@convex-dev/`)
      expect(config).toContain(`app.use(${name})`)
    }
    // The components an app imports directly are its own to mount.
    for (const name of ['actionCache', 'aggregate', 'migrations', 'crons']) expect(config).not.toContain(`app.use(${name})`)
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

describe('website app', () => {
  it('mounts its backend with the exact 0.6 scaffold, which upgrade replaces with the managed file', () => {
    // The docs site's backend is the reference consumer, still on the 0.6
    // layout: its convex.config.ts is 0.6's default template verbatim, plus
    // the two components it imports directly and the presence component
    // Panels mounts. upgrade recognizes that text and replaces it.
    const target = fileURLToPath(new URL('../../website/backend/convex.config.ts', import.meta.url))
    const own = /^(?:import (?:aggregate|migrations|presence) from .*|app\.use\((?:aggregate|migrations|presence)\)|\/\/ The playground's own: .*|\/\/ backfills \(migrations\.ts\).*)\n/gm
    const root = mkdtempSync(join(tmpdir(), 'website-convex-config-'))
    try {
      mkdirSync(join(root, 'backend'))
      writeFileSync(join(root, 'backend/auth.ts'), 'export {}\n')
      writeFileSync(join(root, 'backend/convex.config.ts'), readFileSync(target, 'utf-8').replace(own, ''))
      expect(moveManagedFiles(root)).toMatchObject({ moved: true, replaced: ['backend/convex.config.ts'] })
      expect(readFileSync(join(root, 'backend/convex.config.ts'), 'utf-8')).toBe(BACKEND_FILE_TEMPLATES['convex.config.ts'])
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not enable React JSX in backend functions', () => {
    expect(websiteBackendTsconfig).not.toContain('"jsx"')
    expect(websiteBackendTsconfig).toContain('"moduleResolution": "Bundler"')
  })
})
