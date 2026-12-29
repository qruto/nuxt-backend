/**
 * The managed files of an app's functions directory: `convex.config.ts`,
 * `auth.config.ts` and `http.ts`. The package owns their text and the CLI
 * keeps it current (`init`, `dev`, `deploy`, `upgrade`, `doctor --fix`); the
 * Nuxt module never writes one.
 *
 * A managed file opens with the marker line, which carries a hash of the
 * rest of the file as the package wrote it:
 *
 *   // nuxt-backend: managed 3f2a9c1b04de
 *
 * That hash is how a file the package wrote is told from one a person
 * changed. Where the text under the marker still hashes to it, the file is
 * the package's: `current` when it is this version's text, `stale` when a
 * later version changed it, and a stale file is rewritten. Where it does
 * not, a person edited the file and kept the marker: it is `edited`,
 * reported by `doctor` and never rewritten. A file without the marker line
 * is the app's `own`, and nothing here touches it.
 *
 * The hash ignores what a formatter changes (white space, the kind of
 * quote, semicolons, a trailing comma), so an app whose linter rewrites the
 * file's style still holds the package's file.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { finding, type PreflightFinding } from './diagnostics/findings'
import { resolveFunctionsDir } from './functions-dir'
import { readTextIfPresent } from './source-text'

/** What the marker line starts with; a hash follows it. */
export const MANAGED_MARKER = '// nuxt-backend: managed'

/** The managed files, in the order they are written and reported. */
export const MANAGED_FILES = ['convex.config.ts', 'auth.config.ts', 'http.ts'] as const

export type ManagedFile = typeof MANAGED_FILES[number]

/**
 * - `missing`: no such file.
 * - `current`: the package's text for this version.
 * - `stale`: another text of the package's, untouched: an earlier version's,
 *   or an `http.ts` for other stream files than the app has (`managedTemplates`).
 * - `edited`: the marker, over text a person changed.
 * - `own`: no marker, so the app's own file.
 */
export type ManagedState = 'missing' | 'current' | 'stale' | 'edited' | 'own'

/** A text as the hash reads it: without what a formatter changes. */
function normalized(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/["`]/g, '\'').replace(/;/g, '').replace(/,(\s*[)\]}])/g, '$1').replace(/\s+/g, '')
}

/** The hash a marker carries for the text under it. */
export function managedHash(body: string): string {
  return createHash('sha256').update(normalized(body)).digest('hex').slice(0, 12)
}

/** A managed file's marker line and the text under it, or `null` for a text that does not open with the marker. */
function split(text: string): { hash: string | null, body: string } | null {
  const raw = text.startsWith('﻿') ? text.slice(1) : text
  const end = raw.indexOf('\n')
  const first = (end < 0 ? raw : raw.slice(0, end)).trimEnd()
  if (!first.startsWith(MANAGED_MARKER)) return null
  const rest = first.slice(MANAGED_MARKER.length).trim()
  if (rest !== '' && !/^[0-9a-f]{12}$/.test(rest)) return null
  return { hash: rest === '' ? null : rest, body: end < 0 ? '' : raw.slice(end + 1) }
}

/**
 * A managed file's text with its marker line stamped: the hash of what
 * follows the line. `text` opens with the marker, stamped or not.
 */
export function stamped(text: string): string {
  const parts = split(text)
  if (!parts) throw new Error(`A managed file opens with \`${MANAGED_MARKER}\`.`)
  return `${MANAGED_MARKER} ${managedHash(parts.body)}\n${parts.body}`
}

/**
 * The state of an app's file against the package's text for it (`wanted`,
 * stamped). A marker without a hash is one written by hand: its file is
 * `current` when it holds this version's text and `edited` otherwise, since
 * nothing tells an older version's text from a person's.
 */
export function managedState(found: string | undefined, wanted: string): ManagedState {
  if (found === undefined) return 'missing'
  const parts = split(found)
  if (!parts) return 'own'
  const hash = managedHash(parts.body)
  const current = split(wanted)!.hash
  if (hash === current) return 'current'
  return parts.hash === hash ? 'stale' : 'edited'
}

/** One managed file of an app: where it is and how it stands. */
export interface ManagedFileStatus {
  file: ManagedFile
  /** Relative to the app root, `backend/http.ts`. */
  name: string
  path: string
  state: ManagedState
}

/** How each managed file of the app stands against `templates`, the package's text for each. */
export function managedFiles(rootDir: string, templates: Readonly<Record<ManagedFile, string>>): ManagedFileStatus[] {
  const functionsDir = resolveFunctionsDir(rootDir)
  return MANAGED_FILES.map((file) => {
    const path = join(rootDir, functionsDir, file)
    return { file, name: `${functionsDir}/${file}`, path, state: managedState(readTextIfPresent(path), templates[file]) }
  })
}

/**
 * Write the managed files that are missing or stale, and with `force` the
 * edited ones too. Resolves with each file it wrote and the state it
 * replaced. An edited file is otherwise left as it is (`doctor` reports
 * it), and the app's own, whose marker the app deleted, always is.
 */
export function syncManagedFiles(rootDir: string, templates: Readonly<Record<ManagedFile, string>>, { force = false }: { force?: boolean } = {}): Array<{ name: string, was: ManagedState }> {
  const written: Array<{ name: string, was: ManagedState }> = []
  for (const { file, name, path, state } of managedFiles(rootDir, templates)) {
    if (state === 'current' || state === 'own' || (!force && state === 'edited')) continue
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, templates[file])
    written.push({ name, was: state })
  }
  return written
}

/**
 * `doctor`'s check of the managed files: a pass when each is the package's
 * current text or the app's own; a warning for one that is missing or stale,
 * which `--fix` writes; and a warning for one a person edited under the
 * marker, which nothing rewrites: it says the two ways out. Nothing before
 * there is a functions directory.
 */
export function managedFilesFinding(rootDir: string, templates: Readonly<Record<ManagedFile, string>>): PreflightFinding[] {
  if (!existsSync(join(rootDir, resolveFunctionsDir(rootDir)))) return []
  const files = managedFiles(rootDir, templates)
  const of = (state: ManagedState) => files.filter(file => file.state === state).map(file => file.name)
  const { problems, fixes } = managedProblems(of('missing'), of('stale'), of('edited'))
  if (problems.length > 0) return [finding('managed-files', 'warn', problems.join(' '), fixes.join(' '))]
  const own = of('own')
  const owned = own.length > 0 ? ` ${said(own, 'is', 'are')} yours (no marker), and left alone.` : ''
  return [finding('managed-files', 'pass', `The managed files hold this version's text.${owned}`)]
}

/** `names`, then the verb that agrees with how many there are. */
function said(names: readonly string[], one: string, many: string): string {
  return `${names.join(', ')} ${names.length > 1 ? many : one}`
}

/** What is wrong with the managed files, and what fixes it, one sentence each. */
function managedProblems(missing: string[], stale: string[], edited: string[]): { problems: string[], fixes: string[] } {
  const problems = [
    ...missing.length > 0 ? [`${said(missing, 'is', 'are')} missing.`] : [],
    ...stale.length > 0 ? [`${said(stale, 'holds', 'hold')} an earlier text of the package's, not the one this version writes for this app.`] : [],
    ...edited.length > 0 ? [`${said(edited, 'carries', 'carry')} the managed marker over text that was edited by hand, so no command rewrites it and a later version's changes do not arrive.`] : [],
  ]
  const fixes = [
    ...missing.length + stale.length > 0 ? ['Run: npx nuxt-backend doctor --fix (`dev`, `deploy` and `upgrade` write them too).'] : [],
    ...edited.length > 0 ? [`To own an edited file, delete its first line (\`${MANAGED_MARKER} …\`). To take the package's text back, delete the file and run: npx nuxt-backend doctor --fix`] : [],
  ]
  return { problems, fixes }
}
