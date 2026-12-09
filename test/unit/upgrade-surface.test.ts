import { describe, expect, it } from 'vitest'
import surface from '../fixtures/upgrade/0.6.0/surface.json'

// The public surface 0.6.0 published: skills/nuxt-backend/references/surface.json
// at the v0.6.0 tag, saved as it was (`git show v0.6.0:…`). It is the fixed
// input 0.7's rename map is checked against: a name it lists that 0.7 no
// longer exports needs an entry in src/guidance/renames/. Nothing regenerates
// it, so this holds it to the shape that check reads and to the size it had
// at the tag.

// Widened: the JSON types an entry with no types as `never[]`.
const entrypoints: Array<[string, { values: string[], types: string[] }]> = Object.entries(surface.entrypoints)

describe('the 0.6.0 surface snapshot', () => {
  it('lists each import path 0.6.0 exported, with its values and its types apart', () => {
    expect(entrypoints).toHaveLength(26)
    for (const [path, { values, types }] of entrypoints) {
      expect(path === 'nuxt-backend' || path.startsWith('nuxt-backend/'), path).toBe(true)
      expect(new Set(values).size, `${path} values`).toBe(values.length)
      expect(new Set(types).size, `${path} types`).toBe(types.length)
      expect(values.filter(name => types.includes(name)), path).toEqual([])
    }
  })

  it('holds the 772 exports measured at the tag: 129 values and 643 types', () => {
    const values = entrypoints.reduce((sum, [, entry]) => sum + entry.values.length, 0)
    const types = entrypoints.reduce((sum, [, entry]) => sum + entry.types.length, 0)
    expect({ values, types, exports: values + types }).toEqual({ values: 129, types: 643, exports: 772 })
  })

  it('keeps the other kinds of name a release can rename', () => {
    expect(Object.keys(surface)).toEqual(['$comment', 'entrypoints', 'autoImports', 'aliases', 'pages', 'cli', 'errors', 'findings', 'capabilities', 'env', 'functions'])
    expect(surface.$comment).toContain('pnpm generate')
    const { baseModule, ...own } = surface.autoImports
    const counts = (kinds: Record<string, string[]>) => Object.fromEntries(Object.entries(kinds).map(([kind, names]) => [kind, names.length]))
    expect(counts(own)).toStrictEqual({ composables: 76, components: 42, parts: 61, server: 1, middleware: 1 })
    // What the base module registers, which the app reaches through this one.
    expect(counts(baseModule)).toStrictEqual({ composables: 17, types: 7, components: 5, server: 5 })
    expect(Object.keys(surface.env)).toHaveLength(26)
    expect(Object.keys(surface.cli)).toHaveLength(17)
  })
})
