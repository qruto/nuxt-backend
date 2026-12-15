import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RENAMES } from '../../src/guidance/renames'
import before from '../fixtures/upgrade/0.6.0/surface.json'
import next from '../fixtures/upgrade/0.7.0/surface.next.json'

// The rename map against the two surfaces: every difference between what
// 0.6.0 exported (surface.json at its tag) and what was approved for 0.7.0
// (surface.next.json, which test/nuxt/public-surface.test.ts holds the code
// to, name for name). A name 0.7.0 drops has an `export` entry; a name that
// moves to another import path has an `import` entry from its old path to
// the new one.

type Surface = Record<string, { values: string[], types: string[] }>
const old: Surface = before.entrypoints
const promised: Surface = next.entrypoints
const has = (surface: Surface, path: string, name: string) => Boolean(surface[path]?.values.includes(name) || surface[path]?.types.includes(name))
const anywhere = (surface: Surface, name: string) => Object.keys(surface).some(path => has(surface, path, name))
const exportsOf = (surface: Surface) => Object.entries(surface).flatMap(([path, { values, types }]) => [...values, ...types].map(name => [path, name] as const))
const ENTRIES = RENAMES.filter(entry => entry.release === '0.7.0')

describe('the surface approved for 0.7.0', () => {
  it('has nineteen import paths, and the two `.js` aliases Convex imports: twenty-one subpaths', () => {
    expect(Object.keys(promised)).toHaveLength(19)
    expect(Object.keys(next.aliases)).toEqual(['nuxt-backend/convex.config.js', 'nuxt-backend/_generated/component.js'])
    for (const target of Object.values(next.aliases)) expect(Object.keys(promised)).toContain(target)
  })

  it('lists each name once per path, with its values and its types apart', () => {
    for (const [path, { values, types }] of Object.entries(promised)) {
      expect(new Set(values).size, path).toBe(values.length)
      expect(values.filter(name => types.includes(name)), path).toEqual([])
    }
  })
})

describe('the 0.7.0 rename map', () => {
  it('carries every 0.6.0 export that 0.7.0 drops', () => {
    const gone = exportsOf(old).filter(([, name]) => !anywhere(promised, name))
    const carried = new Set(ENTRIES.filter(entry => entry.kind === 'export').map(entry => entry.from))
    expect(gone.length).toBeGreaterThan(500)
    expect(gone.filter(([, name]) => !carried.has(name))).toEqual([])
  })

  it('carries every 0.6.0 export that moves to another import path', () => {
    const moved = exportsOf(old).filter(([path, name]) => anywhere(promised, name) && !has(promised, path, name))
    const imports = ENTRIES.filter(entry => entry.kind === 'import')
    expect(moved.length).toBeGreaterThan(60)
    expect(moved.filter(([path, name]) => !imports.some(entry => entry.from === path && has(promised, entry.to!, name)))).toEqual([])
  })

  it('counts the exports as the docs do', () => {
    const count = (surface: Surface, kind: 'values' | 'types') => Object.values(surface).reduce((sum, entry) => sum + entry[kind].length, 0)
    const [values, types] = [count(promised, 'values'), count(promised, 'types')]
    expect(readFileSync('website/content/docs/10.reference/04.entrypoints.md', 'utf8')).toContain(`0.6 exported ${count(old, 'values')} values and ${count(old, 'types')} types. 0.7 exports ${values} and ${types}:`)
    expect(readFileSync('website/content/docs/07.operate/9.releases/3.upgrade.md', 'utf8')).toContain(`0.6 exported ${count(old, 'values') + count(old, 'types')} names, and 0.7.0 exports ${values + types} `)
  })
})
