import { relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_NAME, root, siblingOrigin, TRY_FLAGS } from '../../scripts/try/kit.mjs'
import { NOTES_FILE } from '../../scripts/try/notes.mjs'
import { CAPABILITIES } from '../../src/convex/core/capabilities/registry'
import { PEOPLE } from '../../templates/panels/backend/samplePeople'
import { panelsRoutes } from '../helpers/panels-routes'
import { read } from './helpers'

// CONTRIBUTING.md's "Try Everything" is the review checklist of `pnpm try`: every
// page Panels serves has a row in it, under its capability's section, and
// everyone in the sample data is in its table. A page or a person added
// later fails here until the guide says how to try it.

const contributing = read('CONTRIBUTING.md')
const guideStart = contributing.indexOf('\n## Try Everything\n')
const text = contributing.slice(guideStart, contributing.indexOf('\n## ', guideStart + 1))
const checklist = text.slice(text.indexOf('\n### The checklist\n'))

/** The checklist's sections by their heading, each with the routes its rows name in "Try it". */
const sections = new Map(checklist.split(/^#### /m).slice(1).map((section) => {
  const [heading = '', ...body] = section.split('\n')
  const routes = body.flatMap(line => line.match(/^\| [^|]+ \| `(\/[^`#?]*)`/)?.[1] ?? [])
  return [heading.trim(), routes] as const
}))

/** Every page Panels serves that a reader can open by its address. */
const pages = panelsRoutes().filter(path => !path.includes(':'))

describe('the Try Everything guide', () => {
  it('is in CONTRIBUTING.md', () => {
    expect(guideStart).toBeGreaterThan(0)
  })

  it('has a row for every page', () => {
    const listed = new Set([...sections.values()].flat())
    expect(pages.length).toBeGreaterThan(20)
    expect(pages.filter(page => !listed.has(page))).toEqual([])
  })

  it('lists each page a capability owns under it, and names no page that does not exist', () => {
    for (const capability of Object.values(CAPABILITIES)) {
      expect(sections.has(capability.title), `### ${capability.title}`).toBe(true)
      expect(capability.playground.filter(page => !sections.get(capability.title)!.includes(page)), capability.title).toEqual([])
    }
    expect([...sections.values()].flat().filter(route => !pages.includes(route))).toEqual([])
  })

  it('names everyone in the sample data, by the address they sign in with', () => {
    const table = text.slice(text.indexOf('\n### Who to sign in as\n'), text.indexOf('\n### The checklist\n'))
    for (const { key, name, email } of PEOPLE) expect(table, key).toContain(`| ${name} | \`${email}\` |`)
  })

  it('signs each row in as someone in the sample data, or as anyone', () => {
    const labels = new Set([...PEOPLE.map(({ name }) => name.split(' ')[0]!), 'Anyone'])
    const rows = checklist.split('\n').filter(line => /^\| [^|-][^|]*\| `\//.test(line))
    expect(rows.length).toBeGreaterThan(30)
    for (const row of rows) {
      const as = row.split('|')[3]!.trim()
      for (const who of as.split(/, then | and /)) expect(labels.has(who), `${as} in ${row.slice(0, 60)}`).toBe(true)
    }
  })
})

describe('the guide\'s commands', () => {
  const scripts = Object.keys((JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts)

  it('names every flag `pnpm try` takes, and no other', () => {
    for (const flag of TRY_FLAGS) expect(text, flag).toContain(`pnpm try ${flag}`)
    const named = new Set([...text.matchAll(/pnpm try (--[a-z-]+)/g)].map(([, flag]) => flag))
    expect([...named].filter(flag => !TRY_FLAGS.includes(flag!))).toEqual([])
  })

  it('runs only scripts the repository has', () => {
    const commands = new Set([...text.matchAll(/pnpm (try(?::[a-z]+)?)\b/g)].map(([, name]) => name!))
    expect(commands.size).toBeGreaterThanOrEqual(4)
    for (const name of commands) expect(scripts, name).toContain(name)
  })

  it('says where the app, the deployment and the notes are', () => {
    const app = `https://${DEFAULT_NAME}.localhost`
    expect(text).toContain(app)
    expect(text).toContain(siblingOrigin(app, 'api'))
    expect(text).toContain(siblingOrigin(app, 'site'))
    // Without the proxy: the dev server's own default origin.
    expect(text).toContain('PORTLESS=0 pnpm try')
    expect(text).toContain('http://localhost:3000')
    expect(text).toContain(relative(root, NOTES_FILE).split(sep).join('/'))
    expect(text).toContain('pnpm try:notes --out')
  })
})
