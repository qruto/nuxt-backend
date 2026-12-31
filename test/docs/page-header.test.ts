import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { REFERENCE_SECTIONS } from '../../website/shared/docs-routes'
import { headingAnchor } from '../../scripts/agent-guidance.mjs'
import { REPOSITORY } from '../../website/shared/page-keys'
import { aheadOfCode, at, contentFile, contentRoute, GENERATED_REFERENCE, read, walk } from './helpers'

// What a docs page's header and aside promise, from its frontmatter: the API
// and Source keys lead somewhere real, and the last-updated date comes from
// git, never from a hand.

const DOCS = 'website/content/docs'
const pages = walk(DOCS, ['.md']).map(file => file.slice(file.indexOf(DOCS)))
const handWritten = pages.filter(file => !`${file}/`.includes(GENERATED_REFERENCE))

/**
 * The hand-written pages that describe built code. A page ahead of it
 * (`status: planned` or `changing`, website/shared/planned.ts) may name
 * a reference page or a file that arrives with the code.
 */
const built = handWritten.filter(file => !aheadOfCode(file))

/** A page's frontmatter, read as YAML: any list style, nested keys, real booleans. */
function fields(file: string): Record<string, unknown> {
  const block = read(file).match(/^---\n([\s\S]*?)\n---\n/)?.[1]
  return (block ? parse(block) as Record<string, unknown> | null : null) ?? {}
}
const withField = (name: string) => built.flatMap((file) => {
  const value = fields(file)[name]
  return typeof value === 'string' && value ? [[contentRoute(file), value] as const] : []
})

describe('the header keys', () => {
  it.each(withField('api'))('%s: API opens a generated reference page (%s)', (_route, target) => {
    const [route, heading] = target.split('#') as [string, string | undefined]
    expect(contentFile(route)).toContain(GENERATED_REFERENCE)
    if (!heading) return
    // An import path with a few exports is a section of the first page.
    const headings = [...read(contentFile(route)).matchAll(/^#{2,3} (.+)$/gm)].map(match => match[1]!)
    const wanted = Object.values(REFERENCE_SECTIONS).includes(heading) ? headings.map(headingAnchor) : headings.map(name => name.toLowerCase().replace(/\(\)$/, ''))
    expect(wanted, `no ${heading} on the page`).toContain(heading)
  })

  it.each(withField('source'))('%s: Source opens a path in the repository (%s)', (_route, target) => {
    expect(existsSync(at(target)), target).toBe(true)
  })

  it('lead into the repository the site names everywhere else', () => {
    const config = read('website/app.config.ts')
    expect(config).toContain(`url: '${REPOSITORY.url}'`)
    expect(config).toContain(`branch: '${REPOSITORY.branch}'`)
  })
})

describe('the aside', () => {
  it.each(handWritten.map(file => [contentRoute(file), file] as const))('%s lists only related pages that exist', (_route, file) => {
    const related = fields(file).related
    if (related === undefined) return
    expect(Array.isArray(related) && related.every(route => typeof route === 'string'), '`related` is a list of routes').toBe(true)
    for (const route of related as string[]) expect(() => contentFile(route), route).not.toThrow()
  })

  it('takes every last-updated date from git: no page writes its own', () => {
    for (const file of pages) expect(fields(file).modifiedAt, file).toBeUndefined()
  })

  // Docus draws the block (related pages, "Was this helpful?", the date)
  // under the table of contents, which a page without headings has none of.
  it('shows its block on a page without headings too, beside the page and in the phone drawer', () => {
    for (const file of ['DocsAsideRight', 'DocsAsideMobileBar']) {
      expect(read(`website/components/docs/${file}.vue`), file).toMatch(/<UContentToc\s+v-if="links\??\.length"[\s\S]*<\/UContentToc>\s*<div\s+v-else[^>]*>\s*<DocsAsideRightBottom standalone \/>/)
    }
  })

  // On a phone the drawer holds a second copy beside the hidden one.
  it('asks "Was this helpful?" under a label of its own, with keys that stay where focus is', () => {
    const feedback = read('website/components/docs/DocsPageFeedback.vue')
    expect(feedback).toMatch(/const labelId = useId\(\)/)
    expect(feedback).toMatch(/:aria-labelledby="labelId"/)
    expect(feedback).not.toMatch(/id="page-feedback"|v-if="!answer"/)
    expect(feedback.match(/:pressed="answer === '(?:yes|no)'"/g)).toHaveLength(2)
    expect(feedback).toMatch(/role="status"/)
  })
})
