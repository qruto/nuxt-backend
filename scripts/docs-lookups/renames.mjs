/**
 * Operate › Releases › Renamed names: for each section of the Upgrade page,
 * the old names its prose does not mention, from the rename map. The guide
 * says what to do; this page is what a search for an old name lands on.
 */
import { RENAMES } from '../../src/guidance/renames/index.ts'
import { code, table } from './markdown.mjs'
import { readText } from './source.mjs'

const UPGRADE_PAGE_FILE = 'website/content/docs/07.operate/9.releases/3.upgrade.md'
export const RENAMES_PAGE_FILE = 'website/content/docs/07.operate/9.releases/4.renames.md'

/** The sections with a table: the region's name, and the heading its entries name. */
export const RENAME_REGIONS = [
  ['renames-wiring', 'One file, `backend.ts`, wires the backend'],
  ['renames-exports', 'Exports take plainer names, and a `define` takes the thing itself'],
  ['renames-billing', 'Billing keeps its own records, and every provider runs one pipeline'],
  ['renames-functions', 'Every function is `api.backend.<name>`, named for what it does'],
  ['renames-cli', 'The CLI prints one envelope, and `doctor` absorbs `status`'],
]

/** What a section says in its own words: its text without its generated regions. */
function proseOf(section) {
  const page = readText(UPGRADE_PAGE_FILE)
  const start = page.indexOf(`\n## ${section}\n`)
  if (start === -1) throw new Error(`${UPGRADE_PAGE_FILE} has no section "${section}"`)
  const end = page.indexOf('\n## ', start + 1)
  return page.slice(start, end === -1 ? undefined : end).replace(/<!-- generated:[\s\S]*?<!-- \/generated:[\w-]+ -->/g, '')
}

/** Whether the prose names `name` as a whole word, not inside a longer one. */
function mentions(prose, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<!\\w)${escaped}(?!\\w)`).test(prose)
}

/** An old name as a cell: a name in code, what has none (`the free plan's subscription`) in words. */
const gone = from => from.startsWith('the ') ? from : code(from)

/** One row per replacement: every old name it takes the place of, then the new one with what else changes. */
export function renamesTable(section) {
  const prose = proseOf(section)
  const rows = new Map()
  for (const { from, to, note, section: of } of RENAMES) {
    if (of !== section || mentions(prose, from)) continue
    const key = `${to}\n${note ?? ''}`
    rows.set(key, { to, note, from: [...rows.get(key)?.from ?? [], from] })
  }
  // The upgrade guide can name them all: no table then, rather than a header alone.
  if (rows.size === 0) return ''
  return table(['Gone', 'Instead'], [...rows.values()].map(({ from, to, note }) => [
    from.map(gone).join(', '),
    [to === null ? 'Nothing' : code(to), note].filter(Boolean).join(': '),
  ]))
}
