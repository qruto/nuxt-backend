import { globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { packageStylesheets, styledCapabilities } from '../../src/nuxt/styles'
import { UI_ENTRIES, UI_INTERNALS, uiPath } from '../../src/ui/registry'

// The package's stylesheets as the module adds them: the tokens first, then
// the shared rules, then each component's and part's, only for the
// capabilities the app uses.

const runtimeDir = fileURLToPath(new URL('../../src/runtime', import.meta.url))
let root: string | undefined
afterEach(() => root && rmSync(root, { recursive: true, force: true }))

describe('the UI registry', () => {
  // A component file with no row is missed by eject and by the stylesheet
  // loader, which reach every file through the registry.
  it('has a row for every component file under src/runtime', () => {
    const rows = new Set([...UI_ENTRIES, ...UI_INTERNALS].map(uiPath))
    const files = globSync('*/components/**/*.vue', { cwd: runtimeDir }).map(file => file.replaceAll('\\', '/').replace(/\.vue$/, ''))
    expect(files.length).toBeGreaterThan(100)
    expect(files.filter(file => !rows.has(file))).toEqual([])
  })
})

describe('the package stylesheets', () => {
  it('load the tokens first, then the shared rules', () => {
    const files = packageStylesheets(runtimeDir, new Set(['auth'])).map(style => style.file)
    expect(files.slice(0, 2)).toEqual(['core/components/tokens.css', 'core/components/shared.css'])
    expect(files).toContain('auth/components/AuthForm.css')
  })

  it('leave billing\'s out without a billing catalog, and name each by the component it styles', () => {
    const auth = packageStylesheets(runtimeDir, new Set(['auth']))
    expect(auth.some(style => style.file.startsWith('billing/'))).toBe(false)
    const both = packageStylesheets(runtimeDir, new Set(['auth', 'billing']))
    expect(both).toContainEqual({ file: 'billing/components/PricingPlanCard.css', name: 'PricingPlanCard' })
    // An internal piece's stylesheet goes with its component, named by none.
    expect(both).toContainEqual({ file: 'shell/components/NoticeGift.css', name: undefined })
  })

  it('detect billing by the billing key backend.ts sets', async () => {
    root = mkdtempSync(join(tmpdir(), 'nb-styles-'))
    expect([...await styledCapabilities(root)]).toEqual(['auth'])
    mkdirSync(join(root, 'backend'))
    const backend = (options: string) => writeFileSync(join(root!, 'backend/backend.ts'), `import { defineBackend } from 'nuxt-backend/server'\nimport { config } from './config.generated'\n\nexport * from 'nuxt-backend/api'\nexport const backend = defineBackend(${options})\n`)
    backend('config')
    expect([...await styledCapabilities(root)]).toEqual(['auth', 'notifications'])
    backend('{ ...config, billing: { plans } }')
    expect([...await styledCapabilities(root)]).toEqual(['auth', 'billing', 'notifications'])
    // Options it cannot read: loading too much beats an unstyled pricing table.
    backend('makeOptions()')
    expect([...await styledCapabilities(root)]).toEqual(['auth', 'billing', 'notifications'])
  })
})
