import { describe, expect, it } from 'vitest'
import { RENAMES } from '../../src/guidance/renames'
import now from '../../skills/nuxt-backend/references/surface.json'
import before from '../fixtures/upgrade/0.7.2/surface.json'

// The rename map against the surface the last release published
// (`skills/nuxt-backend/references/surface.json` at its tag, saved as it
// was): every name it had that is gone since needs an entry in
// src/guidance/renames/. At each release, save the new one and drop the old.

type Exports = Record<string, { values: string[], types: string[] }>
const exportsOf = (entrypoints: Exports) => Object.entries(entrypoints).flatMap(([path, { values, types }]) => [...values, ...types].map(name => `${path} ${name}`))
const named = new Set(RENAMES.map(entry => entry.from.replace(/\(.*$/, '').replace(/^<|>$/g, '')))
/** The names of `old` that `current` lacks and no entry names. */
const unexplained = (old: readonly string[], current: readonly string[]) => old.filter(name => !current.includes(name) && !named.has(name.split(' ').at(-1)!))

describe('the names the last release published', () => {
  it('are exported still, or in the rename map', () => {
    const old = exportsOf(before.entrypoints)
    expect(old.length).toBeGreaterThan(400)
    expect(unexplained(old, exportsOf(now.entrypoints))).toEqual([])
  })

  it.each(['composables', 'components', 'parts', 'server', 'middleware'] as const)('are registered still, or in the rename map: %s', (kind) => {
    expect(unexplained(before.autoImports[kind], now.autoImports[kind])).toEqual([])
  })
})
