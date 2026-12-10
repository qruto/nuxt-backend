import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { LOCK_FILE } from '../../src/api-lock'
import { BACKEND_FILE } from '../../src/backend-file'
import { CONFIG_FILE } from '../../src/config-file'
import { MANAGED_FILES, stamped } from '../../src/managed-files'
import { ENV_EXAMPLE } from '../../src/setup'
import { BACKEND_FILE_TEMPLATES, DEFAULT_INDEX_PAGE_TEMPLATE, DEFAULT_LAYOUT_TEMPLATE } from '../../src/templates'

const rootDir = fileURLToPath(new URL('../..', import.meta.url))
const starterBackend = join(rootDir, 'templates/starter/backend')

/** Every file under `dir` (posix paths relative to it), skipping `_generated`. */
function listFiles(dir: string, prefix = ''): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      if (entry.name === '_generated') return []
      const path = `${prefix}${entry.name}`
      return entry.isDirectory() ? listFiles(join(dir, entry.name), `${path}/`) : [path]
    })
    .sort()
}

describe('the home page init writes', () => {
  it('calls only composables the module registers, and links to ready-made pages that exist', () => {
    const registry = readdirSync(join(rootDir, 'src/nuxt/registry')).map(file => readFileSync(join(rootDir, 'src/nuxt/registry', file), 'utf-8')).join('\n')
    const composables = [...new Set(DEFAULT_INDEX_PAGE_TEMPLATE.match(/\buse[A-Z]\w+/g))]
    expect(composables).toEqual(['useBackendConfig', 'useAuth', 'useBackendPagePath'])
    for (const name of composables) expect(registry, name).toContain(`name: '${name}'`)
    const pages = [...DEFAULT_INDEX_PAGE_TEMPLATE.matchAll(/useBackendPagePath\('(\w+)'\)/g)].map(match => match[1])
    expect(pages).toEqual(['login', 'profile'])
    for (const key of pages) expect(existsSync(join(rootDir, `src/pages/${key}.ts`)), key).toBe(true)
  })
})

describe('templates/starter', () => {
  it('ships the layout init writes beside its root component', () => {
    expect(readFileSync(join(rootDir, 'templates/starter/app/layouts/default.vue'), 'utf-8')).toBe(DEFAULT_LAYOUT_TEMPLATE)
    expect(readFileSync(join(rootDir, 'templates/starter/app/app.vue'), 'utf-8')).toContain('<NuxtLayout>')
  })

  it('holds backend.ts, the three managed files, the generated config and the lock, and nothing else', () => {
    expect(listFiles(starterBackend)).toEqual([BACKEND_FILE, ...MANAGED_FILES, CONFIG_FILE, LOCK_FILE].sort())
  })

  it('stamps each managed file with the hash of its text', () => {
    for (const file of MANAGED_FILES) {
      const text = readFileSync(join(starterBackend, file), 'utf-8')
      expect(stamped(text), `templates/starter/backend/${file} carries a stale marker: run pnpm generate`).toBe(text)
    }
  })

  it('is what init writes, byte for byte', () => {
    // The CLI reads its templates from the starter, and renders the
    // generated config and the lock: `pnpm generate` writes those two here.
    expect(Object.keys(BACKEND_FILE_TEMPLATES).sort()).toEqual(listFiles(starterBackend))
    for (const [file, content] of Object.entries(BACKEND_FILE_TEMPLATES)) {
      expect(readFileSync(join(starterBackend, file), 'utf-8'), `templates/starter/backend/${file} drifted from what init writes`).toBe(content)
    }
  })
})

describe('.env.example in the templates and examples', () => {
  // The file an app created from a template ships is the file
  // `nuxt-backend init` would write: one template, quoted verbatim, so the two
  // can never describe the environment differently.
  it.each(['templates/starter', 'templates/panels', 'examples/advanced'])('%s ships the template init writes', (app) => {
    expect(readFileSync(join(rootDir, app, '.env.example'), 'utf-8')).toBe(ENV_EXAMPLE)
  })
})
