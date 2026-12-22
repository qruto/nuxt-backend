import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { detectCapabilities } from '../../src/nuxt/capabilities'
import { dropsStylesheet, hiddenTextRules, LAYER_ORDER, registerStyles, styledCapabilities } from '../../src/nuxt/styles'
import { REGISTERED_UI, UI_ENTRIES, UI_INTERNALS, UI_SHARED_STYLES, uiPath } from '../../src/ui/registry'

// The package's stylesheets: the tokens and the shared rules load on every
// page; every other one travels with the `.vue` file that loads it
// (`<style src>`), and the build empties those of a capability the app
// does not use, or all of them with `css: false`.

const runtimeDir = fileURLToPath(new URL('../../src/runtime', import.meta.url))

// The Vite plugins a registration adds, for the test to run itself.
const plugins = vi.hoisted((): Array<{ transform: (code: string, id: string) => { code: string } | undefined }> => [])
vi.mock('@nuxt/kit', async original => ({ ...await original<object>(), addVitePlugin: (plugin: typeof plugins[number]) => plugins.push(plugin) }))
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

  // A registered component renders by its name, so an app component of the
  // same name replaces it everywhere: an import by path would keep the
  // packaged one on that page, and load its stylesheet there.
  it('has no packaged file import a registered component by path', () => {
    const registered = new Set(REGISTERED_UI.map(entry => entry.name))
    const byPath = globSync('**/*.{vue,ts}', { cwd: runtimeDir }).flatMap(file => [...readFileSync(join(runtimeDir, file), 'utf8').matchAll(/from '(\.{1,2}\/[^']+\.vue)'/g)]
      .map(match => match[1]!.split('/').at(-1)!.replace(/\.vue$/, ''))
      .filter(name => registered.has(name))
      .map(name => `${file.replaceAll('\\', '/')} imports ${name}`))
    expect(byPath).toEqual([])
  })
})

const componentFiles = () => globSync('*/components/**/*.vue', { cwd: runtimeDir }).map(file => file.replaceAll('\\', '/'))
const styleSources = (file: string) => [...readFileSync(join(runtimeDir, file), 'utf8').matchAll(/<style\b([^>]*)>/g)].map(match => /\bsrc="([^"]+)"/.exec(match[1]!)?.[1] ?? null)

describe('the package stylesheets', () => {
  it('load the tokens first, then the shared rules, on every page', () => {
    expect(UI_SHARED_STYLES.map(style => style.file)).toEqual(['core/components/tokens.css', 'core/components/shared.css'])
  })

  // A stylesheet no file loads never reaches a page, and one loaded by
  // another file's chunk arrives on a page that may not need it.
  it('are each loaded by the `.vue` file of the same name, and only there', () => {
    const files = componentFiles()
    expect(files.length).toBeGreaterThan(100)
    for (const file of files) {
      const own = file.replace(/\.vue$/, '.css')
      const expected = [
        ...readFileSync(join(runtimeDir, file), 'utf8').includes('data-admin=') ? ['./admin.css'] : [],
        ...existsSync(join(runtimeDir, own)) ? [`./${own.split('/').at(-1)}`] : [],
      ]
      expect(styleSources(file), file).toEqual(expected)
    }
  })

  it('leave no stylesheet without the file that loads it', () => {
    const loaded = new Set(componentFiles().flatMap(file => styleSources(file).map(source => join(file, '..', source!).replaceAll('\\', '/'))))
    const shared = new Set(UI_SHARED_STYLES.map(style => style.file))
    const sheets = globSync('*/components/**/*.css', { cwd: runtimeDir }).map(file => file.replaceAll('\\', '/'))
    expect(sheets.filter(sheet => !shared.has(sheet) && !loaded.has(sheet))).toEqual([])
  })

  describe('as the build sees them', () => {
    const root = '/app/node_modules/nuxt-backend/dist/runtime'
    const id = (path: string, query = '') => `${root}/${path}${query}`
    const authOnly = dropsStylesheet([root], new Set(['auth']))

    it('empty billing\'s without a billing catalog, an internal piece\'s by its own capability included', () => {
      expect(authOnly(id('billing/components/PricingPlanCard.css', '?vue&type=style&index=0&src=true&lang.css'))).toBe(true)
      expect(authOnly(id('shell/components/NoticeLowCredits.css'))).toBe(true)
      expect(authOnly(id('auth/components/AuthForm.css', '?vue&type=style&index=0&src=true&lang.css'))).toBe(false)
      // The admin family's has no capability of its own: it stays.
      expect(authOnly(id('auth/components/admin/admin.css'))).toBe(false)
      expect(dropsStylesheet([root], new Set(['auth', 'billing']))(id('billing/components/PricingPlanCard.css'))).toBe(false)
    })

    it('empty every one of the package\'s with `css: false`, and nothing else', () => {
      const none = dropsStylesheet([root], false)
      expect(none(id('core/components/tokens.css'))).toBe(true)
      expect(none(id('auth/components/AuthForm.vue', '?vue&type=style&index=0&lang.css'))).toBe(true)
      // The component's own code, and an app's stylesheet, stay.
      expect(none(id('auth/components/AuthForm.vue'))).toBe(false)
      expect(none(id('auth/components/AuthForm.vue', '?vue&type=script&setup=true&lang.ts'))).toBe(false)
      expect(none('/app/app/assets/main.css')).toBe(false)
      expect(none('/app/app/components/AuthForm.css')).toBe(false)
    })

    it('keep the words meant for screen readers hidden with `css: false`, and no other rule', () => {
      const sheets = globSync('*/components/**/*.css', { cwd: runtimeDir }).map(file => file.replaceAll('\\', '/'))
      const hiding = sheets.filter(sheet => /^\s+clip-path: inset\(50%\)/m.test(readFileSync(join(runtimeDir, sheet), 'utf8')))
      expect(hiding.length).toBeGreaterThan(10)
      for (const sheet of sheets) {
        const code = hiddenTextRules(readFileSync(join(runtimeDir, sheet), 'utf8'))
        const rules = [...code.matchAll(/\{([^{}]*)\}/g)].map(match => match[1]!)
        expect(rules.every(rule => rule.includes('clip-path: inset(50%)') && rule.includes('position: absolute')), sheet).toBe(true)
        // A name hidden only on a narrow screen is no such word.
        expect(rules.length > 0, sheet).toBe(hiding.includes(sheet) && sheet !== 'shell/components/AccountMenu.css')
        if (code) expect(code).toMatch(/^@layer nuxt-backend\{/)
      }
    })

    it('say so in the build\'s own transform: emptied but for those words, and untouched when styled', () => {
      const transformed = (css: boolean | undefined, sheet: string) => {
        plugins.length = 0
        registerStyles(css, { billing: true, notifications: true } as never, { resolve: () => runtimeDir } as never, { options: { css: [], app: { head: {} } } } as never)
        const code = readFileSync(join(runtimeDir, sheet), 'utf8')
        return plugins[0]!.transform(code, join(runtimeDir, sheet))?.code
      }
      expect(transformed(false, 'shell/components/AccountMenu.css')).toBe('')
      expect(transformed(false, 'events/components/AuditLog.css')).toMatch(/\[data-audit='status'\]/)
      expect(transformed(undefined, 'events/components/AuditLog.css')).toBeUndefined()
    })

    it('read a Windows path as the same file, whatever its separators and letter case', () => {
      expect(dropsStylesheet(['C:\\app\\runtime'], false, true)('C:\\app\\runtime\\auth\\components\\AuthForm.css')).toBe(true)
      // Vite may name the drive and the folders in another case than the module resolved them.
      expect(dropsStylesheet(['C:\\App\\Runtime'], false, true)('c:/app/runtime/auth/components/AuthForm.css')).toBe(true)
      const windows = dropsStylesheet(['C:\\App\\Runtime'], new Set(['auth']), true)
      expect(windows('c:/app/runtime/billing/components/pricingplancard.css?vue&type=style&index=0&src=true&lang.css')).toBe(true)
      expect(windows('c:/app/runtime/auth/components/authform.css')).toBe(false)
      // Elsewhere, letter case names another file.
      expect(dropsStylesheet(['/App/Runtime'], false, false)('/app/runtime/auth/components/AuthForm.css')).toBe(false)
    })
  })

  // In development Vite adds a component's stylesheet when its module runs,
  // which can be before the tokens': the page itself has to set the order.
  it('declare the layer order as the page\'s first style, as the tokens do, and not with `css: false`', () => {
    const styles = (css: false | undefined) => {
      const nuxt = { options: { css: [], app: { head: { style: ['body{}'] } } } }
      registerStyles(css, { billing: true, notifications: true } as never, { resolve: () => runtimeDir } as never, nuxt as never)
      return nuxt.options.app.head.style
    }
    expect(styles(undefined)).toEqual([{ innerHTML: LAYER_ORDER, tagPriority: 'critical' }, 'body{}'])
    expect(readFileSync(join(runtimeDir, 'core/components/tokens.css'), 'utf8')).toContain(`\n${LAYER_ORDER}\n`)
    expect(styles(false)).toEqual(['body{}'])
  })

  it('load the stylesheets of the capabilities the build detected', async () => {
    root = mkdtempSync(join(tmpdir(), 'nb-styles-'))
    const styled = async () => [...styledCapabilities(await detectCapabilities(root!))]
    expect(await styled()).toEqual(['auth'])
    mkdirSync(join(root, 'backend'))
    const backend = (options: string) => writeFileSync(join(root!, 'backend/backend.ts'), `import { defineBackend } from 'nuxt-backend/server'\nimport { config } from './config.generated'\n\nexport * from 'nuxt-backend/api'\nexport const backend = defineBackend(${options})\n`)
    backend('config')
    expect(await styled()).toEqual(['auth', 'notifications'])
    backend('{ ...config, billing: { plans } }')
    expect(await styled()).toEqual(['auth', 'billing', 'notifications'])
    // Options it cannot read: loading too much beats an unstyled pricing table.
    backend('makeOptions()')
    expect(await styled()).toEqual(['auth', 'billing', 'notifications'])
  })
})
