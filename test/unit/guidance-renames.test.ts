import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RENAMES, UPGRADE_PAGE, headingAnchor, sectionUrl } from '../../src/guidance/renames'
import { packRenames, type RenameMap, SCOPES, SECTION_TITLES, unpackRenames } from '../../src/guidance/renames/map'

// The rename map's own shape. test/docs/agent-guidance.test.ts holds it to
// the Upgrade page; this holds every entry to the contract `Rename` states,
// in the project coverage measures.
describe('the rename map', () => {
  it.each(RENAMES.map(entry => [entry.from, entry] as const))('`%s` names its change and its section', (_from, entry) => {
    expect(entry.from.trim()).not.toBe('')
    expect(['renamed', 'reshaped', 'removed']).toContain(entry.change)
    expect(entry.section.trim()).not.toBe('')
    expect(entry.section.startsWith('#')).toBe(false)
    // Only a removal may leave nothing in its place.
    if (entry.change !== 'removed') expect(entry.to).not.toBeNull()
    if (entry.to !== null) expect(entry.to.trim()).not.toBe('')
  })

  it.each(RENAMES.map(entry => [entry.from, entry] as const))('`%s` gives the fields it carries their shape', (_from, entry) => {
    if (entry.release !== undefined) expect(entry.release).toMatch(/^\d+\.\d+\.\d+$/)
    if (entry.scope !== undefined) {
      expect(entry.scope.length).toBeGreaterThan(0)
      // Globs from the app's root.
      for (const glob of entry.scope) expect(/^\.?\//.test(glob), glob).toBe(false)
    }
    if (entry.match !== undefined) expect(() => new RegExp(entry.match!)).not.toThrow()
    // A mechanical edit has a name to write, and a pattern and files to find the old one in.
    if (entry.auto) {
      expect(entry.to).not.toBeNull()
      expect(entry.match).toBeDefined()
      expect(entry.scope).toBeDefined()
    }
  })

  // A reader writes `to` in place of each match, so a mechanical edit's
  // `to` is what replaces the matched text and no more: a function's name
  // alone, since a call's arguments stay where the app wrote them, and a
  // row says in its note when they change.
  it.each(RENAMES.filter(entry => entry.auto).map(entry => [entry.from, entry] as const))('`%s` writes no call where it is made for you', (_from, entry) => {
    expect(entry.to).not.toMatch(/\(/)
    if (entry.kind === 'composable' || entry.kind === 'export') expect(entry.to).toMatch(/^[A-Z_$][\w$]*$/i)
  })

  // A pattern that finds less than the whole old name writes `to` into the
  // rest of it: `npx nuxt-backend status` became `npx npx nuxt-backend doctor`.
  it.each(RENAMES.filter(entry => entry.auto).map(entry => [entry.from, entry] as const))('`%s`, where it is made for you, becomes the new name and nothing else', (_from, entry) => {
    const name = entry.from.replace(/\(.*\)$/, '')
    const [before, after] = entry.kind === 'import' ? [`from '${name}'`, `from '${entry.to}'`] : [name, entry.to]
    expect(before.replace(new RegExp(entry.match!, 'g'), found => found.includes(entry.from) ? found.replaceAll(entry.from, entry.to!) : entry.to!)).toBe(after)
  })

  it('keeps one entry per old name in a section, and one per new path for an import path that splits', () => {
    const keys = RENAMES.map(entry => `${entry.section}\n${entry.from}${entry.kind === 'import' ? `\n${entry.to}` : ''}`)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('gives every section an anchor of its own', () => {
    const sections = [...new Set(RENAMES.map(entry => entry.section))]
    const anchors = sections.map(headingAnchor)
    expect(anchors.every(anchor => /^[\p{Ll}\p{N}_-]+$/u.test(anchor))).toBe(true)
    expect(new Set(anchors).size).toBe(sections.length)
  })

  it('keeps an underscore, as the site writes the anchor of a heading that names a variable', () => {
    expect(headingAnchor('The site URL variable is `NUXT_PUBLIC_BACKEND_SITE_URL`')).toBe('the-site-url-variable-is-nuxt_public_backend_site_url')
  })

  it('links a section on the Upgrade page', () => {
    expect(sectionUrl('A composable falls back when the app lacks its backend file'))
      .toBe(`${UPGRADE_PAGE}#a-composable-falls-back-when-the-app-lacks-its-backend-file`)
    expect(sectionUrl('`billing sync` prices every product in the organization\'s currency'))
      .toBe(`${UPGRADE_PAGE}#billing-sync-prices-every-product-in-the-organizations-currency`)
  })
})

// renames.json states each section and each shared scope once. What an entry
// names has to be in the file, since a reader has nothing else.
describe('the shipped rename map', () => {
  const shipped = JSON.parse(readFileSync('skills/nuxt-backend/references/renames.json', 'utf8')) as RenameMap
  const full = RENAMES.map(entry => ({ ...entry, url: sectionUrl(entry.section) }))

  it('holds every entry, whole once its keys are read', () => {
    expect(unpackRenames(shipped)).toEqual(full)
  })

  it('names a section and a scope the file has, and leaves a glob as it is', () => {
    for (const entry of shipped.renames) {
      expect(Object.keys(shipped.sections), entry.from).toContain(entry.section)
      for (const item of entry.scope ?? []) expect(item in shipped.scopes || /[./*]/.test(item), `${entry.from}: ${item}`).toBe(true)
    }
    for (const name of Object.keys(shipped.scopes)) expect(name).toMatch(/^[a-z]+$/)
  })

  it('states a section and a scope once, and none that no entry names', () => {
    const named = new Set(shipped.renames.flatMap(entry => [entry.section, ...entry.scope ?? []]))
    expect([...Object.keys(shipped.sections), ...Object.keys(shipped.scopes)].filter(key => !named.has(key))).toEqual([])
    for (const entry of shipped.renames) expect(entry).not.toHaveProperty('url')
  })

  it('keeps one entry, section and scope per line', () => {
    const lines = readFileSync('skills/nuxt-backend/references/renames.json', 'utf8').split('\n').map(line => line.trim().replace(/,$/, ''))
    for (const entry of shipped.renames) expect(lines).toContain(JSON.stringify(entry))
    for (const [key, value] of Object.entries({ ...shipped.sections, ...shipped.scopes })) expect(lines).toContain(`${JSON.stringify(key)}: ${JSON.stringify(value)}`)
  })

  it('gives every section a key of its own', () => {
    expect(new Set(Object.values(SECTION_TITLES)).size).toBe(Object.keys(SECTION_TITLES).length)
    expect(Object.keys(SECTION_TITLES)).toContain('stripe-catalog')
  })

  it('names a run of globs wherever it stands in a scope, and refuses a section it does not know', () => {
    const entry = { ...RENAMES[0]!, scope: ['nuxt.config.ts', ...SCOPES.app!, ...SCOPES.backend!, 'backend/**/*.ts'] }
    const packed = packRenames([entry])
    expect(packed.renames[0]!.scope).toEqual(['nuxt.config.ts', 'app', 'backend', 'backend/**/*.ts'])
    expect(unpackRenames(packed)).toEqual([{ ...entry, url: sectionUrl(entry.section) }])
    expect(() => packRenames([{ ...entry, section: 'No such section' }])).toThrow('No such section')
  })
})
