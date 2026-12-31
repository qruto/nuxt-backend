import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addEmailTemplate, closeMatches, eject, ejectables, ejectedFiles, rewriteImports, sourceOf } from '../../src/cli/eject'
import { packagedFunctions } from '../../src/api-lock'
import { CommandFailure } from '../../src/cli/failure'
import { ejectedChanges, formatEjected } from '../../src/cli/ejected'
import { packageVersion } from '../../src/dirs'
import { pageFile } from '../../src/pages'
import { UI_PARTS } from '../../src/ui/registry'

// `nuxt-backend eject`: the packaged source copied into an app, stamped
// with the version, and `eject --diff`'s view of it later.

let root: string
const version = packageVersion()
const read = (file: string) => readFileSync(join(root, file), 'utf8')
/** The app's backend.ts, as the starter ships it unless `options` stands in for `config`. */
const backendText = (options: string) => `import { defineBackend } from 'nuxt-backend/server'\nimport { config } from './config.generated'\n\nexport * from 'nuxt-backend/api'\nexport const backend = defineBackend(${options})\n`
const backendFile = (dir: string, options = 'config') => writeFileSync(join(root, dir, 'backend.ts'), backendText(options))

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nb-eject-'))
  mkdirSync(join(root, 'app'), { recursive: true })
  mkdirSync(join(root, 'backend'), { recursive: true })
  writeFileSync(join(root, 'nuxt.config.mjs'), 'export default {}\n')
  backendFile('backend')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('eject', () => {
  it('lists every part, component, page and email', () => {
    const targets = ejectables(root).map(entry => entry.target)
    for (const part of UI_PARTS) expect(targets).toContain(part.name)
    expect(targets).toEqual(expect.arrayContaining(['AuthForm', 'PricingTable', 'page:pricing', 'page:login', 'email:invite', 'email:otp']))
  })

  it('copies a part and its CSS into app/components, stamped, its imports through the package\'s aliases', async () => {
    const report = await eject(root, 'PricingPlanCard')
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

  it('copies a part with no stylesheet of its own as its .vue alone', async () => {
    expect((await eject(root, 'AuthFormCode')).written).toEqual(['app/components/AuthFormCode.vue'])
    expect(read('app/components/AuthFormCode.vue')).not.toContain('<style')
  })

  it('copies the admin family\'s stylesheet beside an admin part once, and keeps the app\'s copy after that', async () => {
    expect((await eject(root, 'AdminUserDrawer')).written).toEqual(['app/components/AdminUserDrawer.vue', 'app/components/admin.css'])
    // A stylesheet beside the copy, so Nuxt extracts it with the component: no render-blocking link.
    expect(read('app/components/AdminUserDrawer.vue').match(/<style src=[^>]*>/g)).toEqual(['<style src="./admin.css">'])
    expect(read('app/components/admin.css').split('\n')[0]).toBe(`/* nuxt-backend eject: AdminUserDrawer@${version} */`)
    expect(read('app/components/admin.css')).toContain('[data-admin=')
    writeFileSync(join(root, 'app/components/admin.css'), '/* the app\'s own */\n')
    expect((await eject(root, 'AdminWorkspaceDrawer')).written).toEqual(['app/components/AdminWorkspaceDrawer.vue'])
    expect((await eject(root, 'AdminUserDrawer', { force: true })).written).toEqual(['app/components/AdminUserDrawer.vue'])
    expect(read('app/components/admin.css')).toBe('/* the app\'s own */\n')
    // eject --diff compares the family's stylesheet against the package's, not the part's own.
    expect(sourceOf(root, { target: 'AdminUserDrawer', version, file: 'app/components/admin.css' })).toBe('src/runtime/auth/components/admin/admin.css')
    expect(sourceOf(root, { target: 'PricingPlanCard', version, file: 'app/components/PricingPlanCard.css' })).toBe('src/runtime/billing/components/PricingPlanCard.css')
  })

  it('copies a page to its path with the guard the module puts on it', async () => {
    expect((await eject(root, 'page:settings')).written).toEqual(['app/pages/settings.vue'])
    expect(read('app/pages/settings.vue')).toContain('definePageMeta({ auth: true })\ndefineOptions(')
    await eject(root, 'page:admin')
    expect(read('app/pages/admin.vue')).toContain('definePageMeta({ auth: { admin: true, hidden: true } })')
    await eject(root, 'page:login')
    expect(read('app/pages/login.vue')).not.toContain('definePageMeta')
    expect(read('app/pages/login.vue')).toContain('from \'#backend/runtime/shell/components/PageFrame.vue\'')
  })

  it('writes every page to the file Nuxt reads its default path from', async () => {
    const written: Record<string, string> = {}
    for (const { target } of ejectables(root).filter(entry => entry.kind === 'page')) written[target.slice('page:'.length)] = (await eject(root, target)).written[0]!
    expect(written).toEqual({
      acceptInvitation: 'app/pages/accept-invitation.vue',
      accessibility: 'app/pages/legal/accessibility.vue',
      admin: 'app/pages/admin.vue',
      cancel: 'app/pages/cancel.vue',
      connect: 'app/pages/connect.vue',
      connectedApps: 'app/pages/connected-apps.vue',
      gifts: 'app/pages/gifts.vue',
      invite: 'app/pages/invite.vue',
      join: 'app/pages/join.vue',
      keepAccount: 'app/pages/account/keep.vue',
      login: 'app/pages/login.vue',
      pricing: 'app/pages/pricing.vue',
      privacy: 'app/pages/legal/privacy.vue',
      profile: 'app/pages/profile.vue',
      referral: 'app/pages/r/[code].vue',
      report: 'app/pages/report.vue',
      security: 'app/pages/security.vue',
      settings: 'app/pages/settings.vue',
      subprocessors: 'app/pages/legal/subprocessors.vue',
      terms: 'app/pages/legal/terms.vue',
      unsubscribe: 'app/pages/unsubscribe.vue',
      waitlist: 'app/pages/waitlist.vue',
      welcome: 'app/pages/welcome.vue',
    })
  })

  it('writes a page nuxt.config moved to the path it is at, one turned off to its default', async () => {
    writeFileSync(join(root, 'nuxt.config.mjs'), 'export default { backend: { pages: { referral: \'/join/:code\', settings: \'account/preferences/\', pricing: false, welcome: \'/:step(\\\\d+)\' } } }\n')
    expect((await eject(root, 'page:referral')).written).toEqual(['app/pages/join/[code].vue'])
    expect((await eject(root, 'page:settings')).written).toEqual(['app/pages/account/preferences.vue'])
    expect((await eject(root, 'page:pricing')).written).toEqual(['app/pages/pricing.vue'])
    await expect(eject(root, 'page:welcome')).rejects.toThrow(/No page file name gives the path `pages\.welcome` sets, `\/:step\(\\d\+\)`/)
    // A file in the way is the one at the moved path.
    await expect(eject(root, 'page:referral')).rejects.toThrow(/app\/pages\/join\/\[code\]\.vue already exists/)
  })

  it('writes no page while nuxt.config does not load, or where there is none', async () => {
    writeFileSync(join(root, 'nuxt.config.mjs'), 'throw new Error(\'broken\')\n')
    await expect(eject(root, 'page:pricing')).rejects.toThrow(/no nuxt\.config loaded here/)
    rmSync(join(root, 'nuxt.config.mjs'))
    await expect(eject(root, 'page:pricing')).rejects.toThrow(/no nuxt\.config loaded here/)
    await expect(eject(root, 'AuthFormCode')).resolves.toBeDefined()
  })

  it('copies an email\'s own source as an override, and names the line a backend.ts it cannot edit needs', async () => {
    backendFile('backend', 'options')
    const report = await eject(root, 'email:invite')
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

  it('lists the email in the backend.ts the starter ships', async () => {
    expect((await eject(root, 'email:invite')).written).toEqual(['backend/emails/invite.ts', 'backend/backend.ts'])
    expect(read('backend/backend.ts')).toContain('import { invite } from \'./emails/invite\'')
    expect(read('backend/backend.ts')).toContain('defineBackend({ ...config, email: { templates: { invite } } })')
  })

  it('adds an email to the templates backend.ts already lists', async () => {
    backendFile('backend', '{ ...config, email: { templates: { invite } } }')
    expect((await eject(root, 'email:emailChanged')).written).toEqual(['backend/emails/email-changed.ts', 'backend/backend.ts'])
    expect(read('backend/backend.ts')).toContain('import { emailChanged } from \'./emails/email-changed\'')
    expect(read('backend/backend.ts')).toContain('email: { templates: { emailChanged, invite } }')
  })

  it('copies the notification email, which switches on the kind, as the one template every notification sends', async () => {
    backendFile('backend', '{ ...config, email: { templates: { invite } } }')
    expect((await eject(root, 'email:notification')).written).toEqual(['backend/emails/notification.ts', 'backend/backend.ts'])
    const copy = read('backend/emails/notification.ts')
    expect(copy.split('\n')[0]).toBe(`// nuxt-backend eject: email:notification@${version}`)
    expect(copy).toContain('import type { EmailData, EmailMessage, EmailRenderContext } from \'nuxt-backend/email\'')
    expect(copy).toContain('export function notification({ email, words, link }: EmailData<\'notification\'>, context: EmailRenderContext): EmailMessage {')
    expect(read('backend/backend.ts')).toContain('email: { templates: { notification, invite } }')
  })

  it('puts an email in the functions directory convex.json names, and finds it there', async () => {
    rmSync(join(root, 'backend'), { recursive: true })
    mkdirSync(join(root, 'convex'))
    writeFileSync(join(root, 'convex.json'), JSON.stringify({ functions: 'convex/' }))
    backendFile('convex', '{ ...config, email: { templates: { otp } } }')
    expect((await eject(root, 'email:invite')).written).toEqual(['convex/emails/invite.ts', 'convex/backend.ts'])
    expect(read('convex/backend.ts')).toContain('email: { templates: { invite, otp } }')
    expect(ejectedFiles(root)).toEqual([expect.objectContaining({ target: 'email:invite', file: 'convex/emails/invite.ts' })])
  })

  it('copies every email with imports an app resolves, each a name nuxt-backend/email exports', async () => {
    const entry = readFileSync(join(import.meta.dirname, '../../src/convex/email/index.ts'), 'utf8')
    const exported = new Set([...entry.matchAll(/export (?:type )?\{([^}]+)\}/g)].flatMap(([, names]) => names!.split(',').map(name => name.trim()).filter(Boolean)))
    for (const { target } of ejectables(root).filter(entry => entry.kind === 'email')) {
      const [written] = (await eject(root, target)).written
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

  it('writes the invite email the Templates page shows', async () => {
    const page = readFileSync(join(import.meta.dirname, '../../website/content/docs/04.build/3.email/2.templates.md'), 'utf8')
    const shown = page.match(/```ts \[backend\/emails\/invite\.ts\]\n([\s\S]*?)```/)![1]!
    await eject(root, 'email:invite')
    expect(read('backend/emails/invite.ts').replace(`@${version}`, '@0.2.0')).toBe(shown)
  })

  it('stops on a file in the way, unless forced', async () => {
    await eject(root, 'AuthFormCode')
    await expect(eject(root, 'AuthFormCode')).rejects.toThrow(/already exists: pass --force/)
    await expect(eject(root, 'AuthFormCode', { force: true })).resolves.toBeDefined()
  })

  it('names the close matches of an unknown name, and writes nothing', async () => {
    await expect(eject(root, 'PricingCard')).rejects.toThrow(CommandFailure)
    await expect(eject(root, 'PricingCard')).rejects.toThrow(/`PricingPlanCard`/)
    expect(closeMatches('pricing', ['PricingTable', 'AuthForm', 'page:pricing'])).toEqual(['page:pricing', 'PricingTable'])
  })
})

describe('eject api', () => {
  it('lists every packaged function in place of the star, and changes nothing the app exports', async () => {
    expect((await eject(root, 'api')).written).toEqual(['backend/backend.ts'])
    const listed = /export \{([^}]+)\} from 'nuxt-backend\/api'/.exec(read('backend/backend.ts'))![1]!.split(',').map(name => name.trim()).filter(Boolean)
    expect(read('backend/backend.ts')).not.toContain('export * from')
    expect(listed.sort()).toEqual(packagedFunctions().map(({ name }) => name).sort())
  })

  it('leaves out a function the app replaces', async () => {
    const { name } = packagedFunctions()[0]!
    writeFileSync(join(root, 'backend/backend.ts'), `${read('backend/backend.ts')}\nexport const ${name} = 1\n`)
    await eject(root, 'api')
    expect(/export \{([^}]+)\} from/.exec(read('backend/backend.ts'))![1]!.split(',').map(entry => entry.trim())).not.toContain(name)
  })

  it('refuses a file with no star, and plans without writing', async () => {
    const before = read('backend/backend.ts')
    expect((await eject(root, 'api', { dryRun: true })).written).toEqual(['backend/backend.ts'])
    expect(read('backend/backend.ts')).toBe(before)
    await eject(root, 'api')
    await expect(eject(root, 'api')).rejects.toThrow('it lists its functions already')
  })
})

describe('the helpers eject is built on', () => {
  it('rewrites relative imports onto the package\'s aliases', () => {
    const text = 'import a from \'../../../core/a11y\'\nimport b from \'../../../../convex/core/locale.js\'\nimport c from \'./view\''
    expect(rewriteImports(text, 'src/runtime/auth/components/account/X.vue')).toBe('import a from \'#backend/a11y\'\nimport b from \'#backend/runtime/../convex/core/locale.js\'\nimport c from \'#backend/runtime/auth/components/account/view\'')
  })

  it.each([
    ['/', 'index'],
    ['/r/:code', 'r/[code]'],
    ['/r/:code()', 'r/[code]'],
    ['/r/:code?', 'r/[[code]]'],
    ['/help/:slug(.*)*', 'help/[...slug]'],
    ['/drafts/:id-preview', 'drafts/[id]-preview'],
    ['/files/v1.2', 'files/v1.2'],
    ['/r/:code(\\d+)', undefined],
    ['/r/:codes+', undefined],
    ['/r/:codes*', undefined],
  ])('names the page file for %s', (path, file) => {
    expect(pageFile(path)).toBe(file)
  })

  it('lists a template in every shape of defineBackend it can edit', async () => {
    const added = async (options: string) => (await addEmailTemplate(backendText(options), 'otp') || '').split('defineBackend(').at(-1)!.trimEnd().slice(0, -1)
    expect(await added('config')).toBe('{ ...config, email: { templates: { otp } } }')
    const starter = readFileSync(join(import.meta.dirname, '../../templates/starter/backend/backend.ts'), 'utf8')
    expect(await addEmailTemplate(starter, 'otp')).toContain('export const backend = defineBackend({ ...config, email: { templates: { otp } } })\n')
    expect(await added('{}')).toBe('{ email: { templates: { otp } } }')
    expect(await added('{ ...config, billing: { catalog } }')).toBe('{ ...config, billing: { catalog }, email: { templates: { otp } } }')
    expect(await added('{\n  ...config,\n  flags,\n}')).toBe('{\n  ...config,\n  flags,\n  email: { templates: { otp } },\n}')
    expect(await added('{ ...config, email: { caps: {} } }')).toBe('{ ...config, email: { templates: { otp }, caps: {} } }')
    expect(await added('{ ...config, email: { templates: { invite } } }')).toBe('{ ...config, email: { templates: { otp, invite } } }')
    expect(await added('{\n  ...config,\n  email: {\n    templates: {\n      invite,\n    },\n  },\n}')).toBe('{\n  ...config,\n  email: {\n    templates: {\n      otp,\n      invite,\n    },\n  },\n}')
    // Another domain's `templates` is not the email one.
    expect(await added('{ ...config, ai: { templates: { x } } }')).toBe('{ ...config, ai: { templates: { x } }, email: { templates: { otp } } }')
  })

  it('imports it after the last import, keeps the file\'s line ends, and changes nothing the second time', async () => {
    const once = await addEmailTemplate(backendText('config').replace(/\n/g, '\r\n'), 'otp')
    expect(once).toContain('from \'./config.generated\'\r\nimport { otp } from \'./emails/otp\'\r\n')
    expect(String(once).replace(/\r\n/g, '')).not.toContain('\n')
    expect(await addEmailTemplate(String(once), 'otp')).toBe(once)
  })

  it.each([
    ['options kept elsewhere', backendText('options')],
    ['a spread that may set email', backendText('{ ...config, ...mine }')],
    ['email options kept elsewhere', backendText('{ ...config, email }')],
    ['templates kept elsewhere', backendText('{ ...config, email: { templates } }')],
    ['a template already listed under that name', backendText('{ ...config, email: { templates: { otp: mine } } }')],
    ['another use of the name', `${backendText('config')}const otp = 1\n`],
    ['no defineBackend', 'export const backend = 1\n'],
    ['a file that does not parse', 'export const = \n'],
  ])('leaves the line to add to the person for %s', async (_, text) => {
    expect(await addEmailTemplate(text, 'otp')).toBe(false)
  })
})

describe('eject --diff and the ejected files', () => {
  it('finds each ejected file by its stamp', async () => {
    await eject(root, 'PricingPlanCard')
    await eject(root, 'email:invite')
    expect(ejectedFiles(root).map(file => file.target).sort()).toEqual(['PricingPlanCard', 'PricingPlanCard', 'email:invite'])
  })

  it('counts and diffs the upstream changes since the stamp\'s version, and reads only', async () => {
    await eject(root, 'PricingPlanCard')
    const copy = read('app/components/PricingPlanCard.vue').replace(`@${version} -->`, '@0.0.1 -->')
    writeFileSync(join(root, 'app/components/PricingPlanCard.vue'), copy)
    const source = async (at: string, path: string) => {
      const current = readFileSync(join(import.meta.dirname, '../..', path), 'utf8')
      return at === version ? current : current.replace('data-pricing="plan"', 'data-pricing="card"')
    }
    const changes = await ejectedChanges(root, { source })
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
