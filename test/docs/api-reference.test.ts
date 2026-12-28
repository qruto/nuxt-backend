import { describe, expect, it } from 'vitest'
import packageJson from '../../package.json' with { type: 'json' }
import { headingAnchor } from '../../scripts/agent-guidance.mjs'
import { COMPOSABLES_REFERENCE, REFERENCE_ROUTE, REFERENCE_SECTIONS } from '../../website/shared/docs-routes'
import { contentRoute, GENERATED_REFERENCE, read, walk } from './helpers'

// The generated API reference (scripts/typedoc-reference.mjs): a page per
// import path and one for the composables, each short enough to read whole.
// The import paths with a few exports are sections of the first page.

const pages = new Map(walk(GENERATED_REFERENCE, ['.md']).map(file => [contentRoute(file), read(file)]))

describe('the API reference', () => {
  /** The import paths of the package, as { slug: name }. */
  const paths = Object.fromEntries(Object.keys(packageJson.exports)
    // Convex generates `_generated/component`, and it ships types only.
    .filter(path => !path.endsWith('.js') && !path.endsWith('.json') && !path.includes('_generated'))
    .map(path => path === '.' ? ['module', 'nuxt-backend'] : [path.slice(2).replace(/[/.]/g, '-'), `nuxt-backend/${path.slice(2)}`]))

  it('has one page per import path, one for the composables and the one that holds the small ones', () => {
    const own = Object.keys(paths).filter(slug => !(slug in REFERENCE_SECTIONS))
    expect([...pages.keys()].sort()).toEqual([REFERENCE_ROUTE, COMPOSABLES_REFERENCE, ...own.map(slug => `${REFERENCE_ROUTE}/${slug}`)].sort())
  })

  it('has a section on the first page for every other import path, under the anchor its links use', () => {
    const headings = [...pages.get(REFERENCE_ROUTE)!.matchAll(/^## (nuxt-backend.*)$/gm)].map(match => match[1]!)
    expect(headings.sort()).toEqual(Object.keys(REFERENCE_SECTIONS).map(slug => paths[slug]).sort())
    for (const [slug, anchor] of Object.entries(REFERENCE_SECTIONS)) expect(headingAnchor(paths[slug]!), slug).toBe(anchor)
  })

  it('keeps each page under 8,000 words', () => {
    const long = [...pages].map(([route, text]) => [route, text.split(/\s+/).length] as const).filter(([, words]) => words > 8000)
    expect(long).toEqual([])
  })

  it('names no source file', () => {
    expect([...pages].filter(([, text]) => /Defined in|\bsrc\/(?:runtime|convex)\//.test(text.replace(/<!--.*?-->/gs, ''))).map(([route]) => route)).toEqual([])
  })
})
