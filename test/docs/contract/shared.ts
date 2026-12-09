import { at, GENERATED_REFERENCE, walk } from '../helpers'

// The docs contract: the hand-written docs against the code, in both
// directions. Every module option is documented where the docs list
// options, every registry name the docs cite exists, README links resolve
// from npm, the contributor docs name real CI jobs, and nothing describes
// the repository as it no longer is. One file per domain (auth, billing,
// cli, data, growth, platform, ui), named after it; this one holds what
// more than one of them reads. Runs in CI's `static` job, which every pull
// request gets — the `test` job is skipped for docs-only changes.
// test/nuxt/public-surface.test.ts covers the package exports and the
// auto-import registry.

export const handWritten = walk('website/content', ['.md'], path => `${path}/`.includes(GENERATED_REFERENCE))
export const prose = [at('README.md'), ...handWritten]

/** An object literal's entries at its own level, each trimmed: `a: 1, b: { c }` → `['a: 1', 'b: { c }']`. */
export function entries(body: string): string[] {
  const items: string[] = []
  let depth = 0
  let item = ''
  for (const character of body) {
    if ('{[('.includes(character)) depth++
    else if ('}])'.includes(character)) depth--
    if (depth === 0 && character === ',') {
      items.push(item.trim())
      item = ''
    }
    else item += character
  }
  return [...items, item.trim()].filter(Boolean)
}
