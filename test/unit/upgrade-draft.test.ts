import { describe, expect, it } from 'vitest'
import { DRAFT_ADDITIONS, DRAFT_RENAMES, RENAMES } from '../../src/guidance/renames'
import * as SECTIONS from '../../src/guidance/renames/0.7/sections'
import before from '../fixtures/upgrade/0.6.0/surface.json'
import next from '../fixtures/upgrade/0.7.0/surface.next.json'

// The 0.7.0 spec, ahead of the code: surface.next.json is the public surface
// it promises per import path, and the draft of the rename map carries every
// difference from the 0.6.0 surface. A name 0.7.0 drops has an `export`
// entry; a name that moves to another import path has an `import` entry from
// its old path to the new one. The lanes that build 0.7.0 move the entries
// into the landed list, and the release replaces surface.next.json with the
// generated surface.

type Surface = Record<string, { values: string[], types: string[] }>
const old: Surface = before.entrypoints
const promised: Surface = next.entrypoints
const has = (surface: Surface, path: string, name: string) => Boolean(surface[path]?.values.includes(name) || surface[path]?.types.includes(name))
const anywhere = (surface: Surface, name: string) => Object.keys(surface).some(path => has(surface, path, name))
const exportsOf = (surface: Surface) => Object.entries(surface).flatMap(([path, { values, types }]) => [...values, ...types].map(name => [path, name] as const))
/** The draft and the 0.7.0 entries a lane has landed: together, every difference. */
const ENTRIES = [...DRAFT_RENAMES, ...RENAMES.filter(entry => entry.release === '0.7.0')]

describe('the 0.7.0 surface the spec promises', () => {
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

describe('the draft of the 0.7.0 rename map', () => {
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

  it('renames an export to a name the 0.7.0 surface promises', () => {
    // The draft only: a landed row may name a component's own helper the spec's surface does not list (the rename gate holds those).
    const renamed = DRAFT_RENAMES.filter(entry => entry.kind === 'export' && entry.change !== 'removed')
    expect(renamed.filter(entry => !anywhere(promised, entry.to!)).map(entry => entry.to)).toEqual([])
  })

  it('names a section of the 0.7.0 Upgrade page for every entry', () => {
    const sections = new Set<string>(Object.values(SECTIONS))
    expect([...DRAFT_RENAMES, ...DRAFT_ADDITIONS].filter(entry => !sections.has(entry.section))).toEqual([])
  })
})
