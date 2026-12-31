import { describe, expect, it } from 'vitest'
import { GENERATED_REFERENCE, read, walk } from './helpers'

// What earns a value its place in a public import path: a page written by
// hand that tells an app when to use it. A constant or a helper nobody can
// point to stays inside the package, where it can change. Types are left out
// (a signature names them), and so are the deployed functions of
// `nuxt-backend/api`, which the composables call for an app.

interface Snapshot { entry: string, exports?: string[] }

/** Paths whose names no page has to name: a file the scaffold or a tool imports whole. */
const WHOLE = new Set(['.', './api', './components', './convex.config'])

const GENERATED = /<!-- generated:([\w-]+) [\s\S]*?<!-- \/generated:\1 -->/g

const prose = walk('website/content/docs', ['.md'])
  .filter(file => !file.startsWith(GENERATED_REFERENCE) && !file.includes('/9.releases/'))
  .map(file => read(file).replace(GENERATED, ''))
  .join('\n')

const named = (name: string) => new RegExp(String.raw`(?<![\w$])${name}(?![\w$])`).test(prose)

const surfaces = walk('test/nuxt/surface', ['.json']).map(file => JSON.parse(read(file)) as Snapshot)

describe('every public value is used in a page written by hand', () => {
  it.each(surfaces.filter(({ entry, exports }) => exports && !WHOLE.has(entry)).map(({ entry, exports }) => [entry, exports!] as const))('%s', (_entry, names) => {
    expect(names.filter(name => name !== 'default' && !named(name)), 'show it in a guide, or take it out of the entry').toEqual([])
  })
})
