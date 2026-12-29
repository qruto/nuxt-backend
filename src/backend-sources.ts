/**
 * The source files of an app's functions directory, and what their text
 * alone tells the CLI: which of them define an `ai.stream`, each of which
 * `http.ts` has to load for `/ai/stream` to find its streams.
 */
import { existsSync, readdirSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { programOf, sourceAt } from './backend-file'
import { resolveFunctionsDir } from './functions-dir'
import { type Node, parse, readTextIfPresent } from './source-text'

/** Every source file under `dir`, generated code and dependencies aside. */
export function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === '_generated' || entry.name === 'node_modules' || entry.name.startsWith('.')) return []
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.isFile() && /\.[cm]?[jt]s$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : []
  })
}

/** `code` with its comments blanked out; strings and template literals stay as written. */
export const withoutComments = (code: string) =>
  code.replace(/(["'`])(?:\\[\s\S]|(?!\1)[^\\])*\1|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, match => match.startsWith('/') ? ' ' : match)

/**
 * The ways the code may write `ai.<call>` where it defines something. The AI
 * SDK's `agent.stream({ prompt })` and its `{ stream }` results are none of
 * these, and neither is a provider SDK's own `chat({ … })`.
 */
const aiForms = (call: string) => [
  // `ai.stream`, `backend.ai.stream`: called, or kept under another name.
  new RegExp(`\\bai\\s*\\.\\s*${call}\\b(?!\\s*\\.)`),
  // `const { stream } = backend.ai`, `const { stream: define } = ai`.
  new RegExp(`\\{[^{}]*\\b${call}\\b[^{}]*\\}\\s*=\\s*(?:[\\w$]+\\s*\\.\\s*)*ai\\b(?!\\s*[.(])`),
  // `const { ai: { stream } } = backend`.
  new RegExp(`\\bai\\s*:\\s*\\{[^{}]*\\b${call}\\b[^{}]*\\}[^{}]*\\}\\s*=`),
  // `stream({ name: …`, on an object of any name or on none.
  new RegExp(`\\b${call}\\s*\\(\\s*\\{\\s*name\\s*:`),
]
const AI_FORMS = { stream: aiForms('stream'), chat: aiForms('chat'), knowledge: aiForms('knowledge') }

/** Whether `code`, its comments blanked out, defines something with `ai.<call>`. */
export const definesWithAi = (code: string, call: keyof typeof AI_FORMS): boolean => AI_FORMS[call].some(form => form.test(code))

/** The code of a source file, its comments blanked out; empty for one that went since it was listed (a checkout, a rebase). */
const codeOf = (path: string) => withoutComments(readTextIfPresent(path) ?? '')

/** A `"use node"` file, whichever directives stand before that one. */
const USE_NODE = /^\s*(?:(?:'[^'\n]*'|"[^"\n]*")[\s;]*)*?['"]use node['"]/

/** A file that defines an `ai.stream`, and how `http.ts` imports it: `./ai/story`. */
export interface StreamFile {
  path: string
  specifier: string
}

/**
 * The files of the app's functions directory that define an `ai.stream`,
 * by name. `backend.ts` and `http.ts` load themselves, and a file
 * `http.ts` must not load is none: one with a second dot in its name
 * (`story.test.ts`), which Convex leaves out, and a `"use node"` one, which
 * can hold no stream.
 */
export function streamFiles(rootDir: string): StreamFile[] {
  const dir = join(rootDir, resolveFunctionsDir(rootDir))
  return sourceFiles(dir)
    .filter(path => /^[^.]+\.[jt]s$/.test(basename(path)))
    .map(path => ({ path, specifier: `./${relative(dir, path).split(sep).join('/').replace(/\.[jt]s$/, '')}` }))
    .filter(({ path, specifier }) => {
      if (specifier === './backend' || specifier === './http') return false
      const code = codeOf(path)
      return definesWithAi(code, 'stream') && !USE_NODE.test(code)
    })
    .sort((left, right) => left.specifier < right.specifier ? -1 : 1)
}

/** The module an import or a re-export loads when the file runs: none for one of types alone, which leaves nothing in the code. */
function loadedModule(statement: Node): string | undefined {
  const isType = ({ importKind, exportKind }: Node) => importKind === 'type' || exportKind === 'type'
  const names = statement.specifiers as Node[] | undefined
  if (isType(statement) || (names?.length && names.every(isType))) return undefined
  return (statement.source as Node | null | undefined)?.value as string | undefined
}

/** Every file `entry` loads: itself, and those its relative imports and re-exports lead to. */
export async function loadedFiles(entry: string): Promise<ReadonlySet<string>> {
  const magicast = await import('magicast')
  const loaded = new Set([entry])
  // A set is walked in the order it is filled, the files added on the way included.
  for (const path of loaded) {
    const parsed = parse(magicast, readTextIfPresent(path) ?? '')
    // A file that doesn't parse stops the push, which says where.
    if (typeof parsed === 'string') continue
    for (const statement of programOf(parsed).body as Node[]) {
      const file = sourceAt(dirname(path), loadedModule(statement) ?? '')
      if (file) loaded.add(file)
    }
  }
  return loaded
}
