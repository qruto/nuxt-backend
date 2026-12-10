import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addEmailTemplate, closeMatches, eject, EjectError, ejectables, ejectedFiles, rewriteImports, sourceOf } from '../../src/cli/eject'
import { ejectedChanges, formatEjected } from '../../src/cli/upgrade/ejected'
import { packageVersion } from '../../src/dirs'
import { UI_PARTS } from '../../src/ui/registry'

// `nuxt-backend eject`: the packaged source copied into an app, stamped
// with the version, and `upgrade`'s view of it later.

let root: string
const version = packageVersion()
const read = (file: string) => readFileSync(join(root, file), 'utf8')
/** The app's backend.ts, as the starter ships it unless `options` stands in for `config`. */
const backendFile = (dir: string, options = 'config') => writeFileSync(join(root, dir, 'backend.ts'), `import { defineBackend } from 'nuxt-backend/server'\nimport { config } from './config.generated'\n\nexport * from 'nuxt-backend/api'\nexport const backend = defineBackend(${options})\n`)

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nb-eject-'))
  mkdirSync(join(root, 'app'), { recursive: true })
  mkdirSync(join(root, 'backend'), { recursive: true })
  backendFile('backend')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('eject', () => {
  it('lists every part, component, page and email', () => {
    const targets = ejectables(root).map(entry => entry.target)
    for (const part of UI_PARTS) expect(targets).toContain(part.name)
    expect(targets).toEqual(expect.arrayContaining(['AuthForm', 'PricingTable', 'page:pricing', 'page:login', 'email:invite', 'email:otp']))
  })

  it('copies a part and its CSS into app/components, stamped, its imports through the package\'s aliases', () => {
    const report = eject(root, 'PricingPlanCard')
    expect(report.written).toEqual(['app/components/PricingPlanCard.vue', 'app/components/PricingPlanCard.css'])
    const copy = read('app/components/PricingPlanCard.vue')
    expect(copy.split('\n')[0]).toBe(`<!-- nuxt-backend eject: PricingPlanCard@${version} -->`)
    expect(copy).toContain('from \'#backend/parts\'')
    expect(copy).toContain('from \'#backend/a11y\'')
    expect(copy).toContain('from \'#backend/runtime/billing/components/pricing-table\'')
    expect(copy).not.toMatch(/from '\.{1,2}\//)
    // The source's own <style src>, once: the copy beside it is the one it loads.
    expect(copy.match(/<style src=[^>]*>/g)).toEqual(['<style src="./PricingPlanCard.css">'])
    const css = read('app/components/PricingPlanCard.css')
    expect(css.split('\n')[0]).toBe(`/* nuxt-backend eject: PricingPlanCard@${version} */`)
    expect(css).toContain('@layer nuxt-backend {')
  })

  it('copies a part with no stylesheet of its own as its .vue alone', () => {
    expect(eject(root, 'AuthFormCode').written).toEqual(['app/components/AuthFormCode.vue'])
    expect(read('app/components/AuthFormCode.vue')).not.toContain('<style')
  })

  it('copies the admin family\'s stylesheet beside an admin part once, and keeps the app\'s copy after that', () => {
    expect(eject(root, 'AdminUserDrawer').written).toEqual(['app/components/AdminUserDrawer.vue', 'app/components/admin.css'])
    // A stylesheet beside the copy, so Nuxt extracts it with the component: no render-blocking link.
    expect(read('app/components/AdminUserDrawer.vue').match(/<style src=[^>]*>/g)).toEqual(['<style src="./admin.css">'])
    expect(read('app/components/admin.css').split('\n')[0]).toBe(`/* nuxt-backend eject: AdminUserDrawer@${version} */`)
    expect(read('app/components/admin.css')).toContain('[data-admin=')
    writeFileSync(join(root, 'app/components/admin.css'), '/* the app\'s own */\n')
    expect(eject(root, 'AdminWorkspaceDrawer').written).toEqual(['app/components/AdminWorkspaceDrawer.vue'])
    expect(eject(root, 'AdminUserDrawer', { force: true }).written).toEqual(['app/components/AdminUserDrawer.vue'])
    expect(read('app/components/admin.css')).toBe('/* the app\'s own */\n')
    // upgrade diffs the family's stylesheet against the package's, not the part's own.
    expect(sourceOf(root, { target: 'AdminUserDrawer', version, file: 'app/components/admin.css' })).toBe('src/runtime/auth/components/admin/admin.css')
    expect(sourceOf(root, { target: 'PricingPlanCard', version, file: 'app/components/PricingPlanCard.css' })).toBe('src/runtime/billing/components/PricingPlanCard.css')
  })

  it('copies a page to its path with the guard the module puts on it', () => {
    expect(eject(root, 'page:settings').written).toEqual(['app/pages/settings.vue'])
    expect(read('app/pages/settings.vue')).toContain('definePageMeta({ auth: true })\ndefineOptions(')
    eject(root, 'page:admin')
    expect(read('app/pages/admin.vue')).toContain('definePageMeta({ auth: { role: \'admin\', hidden: true } })')
    eject(root, 'page:login')
    expect(read('app/pages/login.vue')).not.toContain('definePageMeta')
    expect(read('app/pages/login.vue')).toContain('from \'#backend/runtime/shell/components/PageFrame.vue\'')
  })

  it('copies an email\'s own source as an override, and names the line backend.ts needs', () => {
    const report = eject(root, 'email:invite')
    expect(report.written).toEqual(['backend/emails/invite.ts'])
    expect(report.todo).toBe('Add `invite` to `defineBackend({ email: { templates } })` in backend/backend.ts: `import { invite } from \'./emails/invite\'`.')
    expect(read('backend/emails/invite.ts').split('\n').slice(0, 2)).toEqual([
      `// nuxt-backend eject: email:invite@${version}`,
      '// Sent in place of the packaged `invite` email: ../backend.ts lists it in `defineBackend({ email: { templates } })`.',
    ])
    // The blocks and the words as the package writes them, not a call back into the package.
    expect(read('backend/emails/invite.ts')).toContain('blocks: [{ paragraph: intro }, ...linkBlocks(link, t(\'email.invite.action\'), context)]')
    expect(read('backend/emails/invite.ts')).not.toContain('byDefault')
    expect(read('backend/backend.ts')).not.toContain('./emails/invite')
  })

  it('adds an email to the templates backend.ts already lists', () => {
    backendFile('backend', '{ ...config, email: { templates: { invite } } }')
    expect(eject(root, 'email:emailChanged').written).toEqual(['backend/emails/email-changed.ts', 'backend/backend.ts'])
    expect(read('backend/backend.ts')).toContain('import { emailChanged } from \'./emails/email-changed\'')
    expect(read('backend/backend.ts')).toContain('email: { templates: { emailChanged, invite } }')
  })

  it('copies the notification email, which switches on the kind, as the one template every notification sends', () => {
    backendFile('backend', '{ ...config, email: { templates: { invite } } }')
    expect(eject(root, 'email:notification').written).toEqual(['backend/emails/notification.ts', 'backend/backend.ts'])
    const copy = read('backend/emails/notification.ts')
    expect(copy.split('\n')[0]).toBe(`// nuxt-backend eject: email:notification@${version}`)
    expect(copy).toContain('import type { EmailMessage, EmailRenderContext, NotificationEmailData } from \'nuxt-backend/email\'')
    expect(copy).toContain('export function notification({ email, words, link }: NotificationEmailData, context: EmailRenderContext): EmailMessage {')
    expect(read('backend/backend.ts')).toContain('email: { templates: { notification, invite } }')
  })

  it('puts an email in the functions directory convex.json names, and finds it there', () => {
    rmSync(join(root, 'backend'), { recursive: true })
    mkdirSync(join(root, 'convex'))
    writeFileSync(join(root, 'convex.json'), JSON.stringify({ functions: 'convex/' }))
    backendFile('convex', '{ ...config, email: { templates: { otp } } }')
    expect(eject(root, 'email:invite').written).toEqual(['convex/emails/invite.ts', 'convex/backend.ts'])
    expect(read('convex/backend.ts')).toContain('email: { templates: { invite, otp } }')
    expect(ejectedFiles(root)).toEqual([expect.objectContaining({ target: 'email:invite', file: 'convex/emails/invite.ts' })])
  })

  it('copies every email with imports an app resolves, each a name nuxt-backend/email exports', () => {
    const entry = readFileSync(join(import.meta.dirname, '../../src/convex/email/index.ts'), 'utf8')
    const exported = new Set([...entry.matchAll(/export (?:type )?\{([^}]+)\}/g)].flatMap(([, names]) => names!.split(',').map(name => name.trim()).filter(Boolean)))
    for (const { target } of ejectables(root).filter(entry => entry.kind === 'email')) {
      const [written] = eject(root, target).written
      const copy = read(written!)
      const imports = [...copy.matchAll(/^import (?:type )?\{([^}]+)\} from '([^']+)'/gm)]
      expect(imports.length, target).toBeGreaterThan(0)
      for (const [, names, from] of imports) {
        expect(from, target).toBe('nuxt-backend/email')
        for (const name of names!.split(',').map(part => part.trim())) expect(exported, `${target}: ${name}`).toContain(name)
      }
      const name = target.slice('email:'.length)
      expect(copy, target).toMatch(new RegExp(`^export function ${name}\\(`, 'm'))
    }
  })

  it('writes the invite email the Templates page shows', () => {
    const page = readFileSync(join(import.meta.dirname, '../../website/content/docs/04.build/3.email/2.templates/index.md'), 'utf8')
    const shown = page.match(/```ts \[backend\/emails\/invite\.ts\]\n([\s\S]*?)```/)![1]!
    eject(root, 'email:invite')
    expect(read('backend/emails/invite.ts').replace(`@${version}`, '@0.2.0')).toBe(shown)
  })

  it('stops on a file in the way, unless forced', () => {
    eject(root, 'AuthFormCode')
    expect(() => eject(root, 'AuthFormCode')).toThrow(/already exists: pass --force/)
    expect(() => eject(root, 'AuthFormCode', { force: true })).not.toThrow()
  })

  it('names the close matches of an unknown name, and writes nothing', () => {
    expect(() => eject(root, 'PricingCard')).toThrow(EjectError)
    expect(() => eject(root, 'PricingCard')).toThrow(/`PricingPlanCard`/)
    expect(closeMatches('pricing', ['PricingTable', 'AuthForm', 'page:pricing'])).toEqual(['page:pricing', 'PricingTable'])
  })
})

describe('the helpers eject is built on', () => {
  it('rewrites relative imports onto the package\'s aliases', () => {
    const text = 'import a from \'../../../core/a11y\'\nimport b from \'../../../../convex/core/locale.js\'\nimport c from \'./view\''
    expect(rewriteImports(text, 'src/runtime/auth/components/account/X.vue')).toBe('import a from \'#backend/a11y\'\nimport b from \'#backend/runtime/../convex/core/locale.js\'\nimport c from \'#backend/runtime/auth/components/account/view\'')
  })

  it('adds a template to every shape of setupEmail it can edit, and says so when it cannot', () => {
    expect(addEmailTemplate('import x from \'y\'\nconst email = setupEmail(components, { events: {} })\n', 'otp')).toContain('setupEmail(components, { templates: { otp }, events: {} })')
    expect(addEmailTemplate('import x from \'y\'\nconst email = setupEmail(components, { templates: { invite } })\n', 'otp')).toContain('templates: { otp, invite }')
    expect(addEmailTemplate('const email = setupEmail(components, options)\n', 'otp')).toBe(false)
  })
})

describe('upgrade and the ejected files', () => {
  it('finds each ejected file by its stamp', () => {
    eject(root, 'PricingPlanCard')
    eject(root, 'email:invite')
    expect(ejectedFiles(root).map(file => file.target).sort()).toEqual(['PricingPlanCard', 'PricingPlanCard', 'email:invite'])
  })

  it('counts and diffs the upstream changes since the stamp\'s version, and reads only', async () => {
    eject(root, 'PricingPlanCard')
    const copy = read('app/components/PricingPlanCard.vue').replace(`@${version} -->`, '@0.0.1 -->')
    writeFileSync(join(root, 'app/components/PricingPlanCard.vue'), copy)
    const source = async (at: string, path: string) => {
      const current = readFileSync(join(import.meta.dirname, '../..', path), 'utf8')
      return at === version ? current : current.replace('data-pricing="plan"', 'data-pricing="card"')
    }
    const changes = await ejectedChanges(root, { source, diff: true })
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ target: 'PricingPlanCard', file: 'app/components/PricingPlanCard.vue', from: '0.0.1', to: version, changes: 1 })
    expect(changes[0]!.diff).toContain('-    data-pricing="card"')
    expect(changes[0]!.diff).toContain('+    data-pricing="plan"')
    expect(read('app/components/PricingPlanCard.vue')).toBe(copy)
    expect(formatEjected(changes)[1]).toMatch(/^ {2}PricingPlanCard\s+0\.0\.1 → \S+\s+1 upstream change$/)
  })

  it('says when a part the stamp names is no longer shipped', async () => {
    mkdirSync(join(root, 'app/components'), { recursive: true })
    writeFileSync(join(root, 'app/components/OldPart.vue'), '<!-- nuxt-backend eject: OldPart@0.0.1 -->\n<template><i /></template>\n')
    const [change] = await ejectedChanges(root, { source: async () => '' })
    expect(change).toMatchObject({ target: 'OldPart', removed: true, changes: null })
    expect(formatEjected([change!])[1]).toContain('no longer shipped')
  })
})
