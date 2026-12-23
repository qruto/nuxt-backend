import { describe, expect, it } from 'vitest'
import packageJson from '../../package.json' with { type: 'json' }
import { COMPOSABLES_REFERENCE, REFERENCE_ROUTE } from '../../website/shared/docs-routes'
import { contentRoute, GENERATED_REFERENCE, read, walk } from './helpers'

// The generated API reference (scripts/typedoc-reference.mjs): a page per
// import path and one for the composables, each short enough to read whole.

const pages = new Map(walk(GENERATED_REFERENCE, ['.md']).map(file => [contentRoute(file), read(file)]))

describe('the API reference', () => {
  it('has one page per import path, one for the composables and the one that lists them', () => {
    const paths = Object.keys(packageJson.exports)
      // Convex generates `_generated/component`, and it ships types only.
      .filter(path => !path.endsWith('.js') && !path.endsWith('.json') && !path.includes('_generated'))
      .map(path => `${REFERENCE_ROUTE}/${path === '.' ? 'module' : path.slice(2).replace(/[/.]/g, '-')}`)
    expect([...pages.keys()].sort()).toEqual([REFERENCE_ROUTE, COMPOSABLES_REFERENCE, ...paths].sort())
  })

  it('keeps each page under 8,000 words', () => {
    const long = [...pages].map(([route, text]) => [route, text.split(/\s+/).length] as const).filter(([, words]) => words > 8000)
    expect(long).toEqual([])
  })

  it('names no source file', () => {
    expect([...pages].filter(([, text]) => /Defined in|\bsrc\/(?:runtime|convex)\//.test(text.replace(/<!--.*?-->/gs, ''))).map(([route]) => route)).toEqual([])
  })
})
