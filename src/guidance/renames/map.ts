/**
 * The rename map as `skills/nuxt-backend/references/renames.json` ships it,
 * and how its readers take it apart. Nearly every entry shares its section
 * and its globs with hundreds of others, so the file states each once, at
 * its top, and an entry names them.
 */
import * as SECTIONS_0_8 from './0.8/sections'
import * as SECTIONS_0_9 from './0.9/sections'
import { sectionUrl, type Rename } from './index'

/**
 * The globs more than one change is written in, by the name an entry of
 * `renames.json` calls them by. A glob outside them stands in the entry's
 * `scope` as it is.
 */
export const SCOPES: Readonly<Record<string, readonly string[]>> = {
  app: ['app/**/*.{vue,ts}', 'components/**/*.vue', 'pages/**/*.vue', 'composables/**/*.ts', 'layouts/**/*.vue', 'server/**/*.ts', 'shared/**/*.ts'],
  backend: ['backend/**/*.ts', 'convex/**/*.ts'],
  tests: ['test/**/*.ts', 'tests/**/*.ts', 'vitest.config.ts'],
  scripts: ['package.json', '.github/workflows/*.yml', 'scripts/**'],
  labels: ['app/app.config.ts', 'app.config.ts', 'i18n/locales/*.json', 'locales/*.json'],
  agents: ['.claude/settings.json', '.claude/settings.local.json', 'AGENTS.md', 'CLAUDE.md', '.cursor/**', 'README.md', 'docs/**', 'content/**'],
}

/** Each section's heading by its key, the name of its constant in `sections.ts`: `BILLING_PIPELINE` is `billing-pipeline`. */
export const SECTION_TITLES: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries({ ...SECTIONS_0_9, ...SECTIONS_0_8 }).map(([name, title]) => [name.toLowerCase().replaceAll('_', '-'), title]),
)

/** What `renames.json` holds beside its `$comment`. */
export interface RenameMap {
  /** The Upgrade page sections the entries name, by key. */
  sections: Record<string, { title: string, url: string }>
  /** The globs the entries name, by key. */
  scopes: Record<string, readonly string[]>
  /** Each {@link Rename}, its `section` a key of `sections`, and each item of its `scope` a key of `scopes` or a glob. */
  renames: Rename[]
}

/** `scope` with each run of globs {@link SCOPES} names written as the name. */
function nameScope(scope: readonly string[]): string[] {
  const named: string[] = []
  for (let at = 0; at < scope.length;) {
    const match = Object.entries(SCOPES).find(([, globs]) => globs.every((glob, index) => scope[at + index] === glob))
    named.push(match ? match[0] : scope[at]!)
    at += match ? match[1].length : 1
  }
  return named
}

/** The rename map of `renames`, as `renames.json` holds it. Throws for a section no `sections.ts` has. */
export function packRenames(renames: readonly Rename[]): RenameMap {
  const sections: RenameMap['sections'] = {}
  const rows = renames.map((entry) => {
    const key = Object.keys(SECTION_TITLES).find(name => SECTION_TITLES[name] === entry.section)
    if (!key) throw new Error(`No sections.ts of src/guidance/renames/ has the section "${entry.section}"`)
    sections[key] ??= { title: entry.section, url: sectionUrl(entry.section) }
    return { ...entry, section: key, ...(entry.scope ? { scope: nameScope(entry.scope) } : {}) }
  })
  const used = new Set(rows.flatMap(entry => entry.scope ?? []))
  return { sections, scopes: Object.fromEntries(Object.entries(SCOPES).filter(([name]) => used.has(name))), renames: rows }
}

/** The entries of a rename map, each with its section's title and link and the globs of its scope in full. */
export function unpackRenames({ sections, scopes, renames }: RenameMap): (Rename & { url: string })[] {
  return renames.map((entry) => {
    const { title, url } = sections[entry.section]!
    return { ...entry, section: title, url, ...(entry.scope ? { scope: entry.scope.flatMap(item => scopes[item] ?? [item]) } : {}) }
  })
}
