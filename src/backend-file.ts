/**
 * `backend/backend.ts`, read without running it: whether it re-exports
 * `nuxt-backend/api` whole or as a list, which names it exports itself,
 * which other modules it re-exports whole, and which keys the object it
 * hands `defineBackend` sets. `doctor` reads it for the override rule and
 * the lock, the Nuxt module for the optional domains the app turned on.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { BACKEND_MODULE } from './layout'
import { resolveFunctionsDir } from './functions-dir'
import { keyOf, type Magicast, type Node, parse, readTextIfPresent, walk } from './source-text'

/** The app's own file: `defineBackend` and the star. `init` writes it once. */
export const BACKEND_FILE = `${BACKEND_MODULE}.ts`

/** The specifier the packaged functions are exported from. */
export const PACKAGED_API = 'nuxt-backend/api'

/** What a functions file exports, by how. */
interface ModuleExports {
  /** Names the file exports itself: declarations, `export { a }` and `export { a } from './x'`. */
  names: string[]
  /** The source of each `export * from '<source>'`. */
  stars: string[]
  /** The names of each `export { … } from '<source>'`, by source. */
  listed: Map<string, string[]>
}

/** What `backend.ts` says. */
export interface BackendFile {
  /** Relative to the app root, `backend/backend.ts`. */
  name: string
  /** `export * from 'nuxt-backend/api'` is there. */
  star: boolean
  /** The packaged functions it exports by name, in place of the star or beside it. */
  listed: string[]
  /** The names it exports itself, the list above aside. */
  exports: string[]
  /** Every other module it re-exports whole, each with the names that module exports; `null` for one that could not be read. */
  stars: Array<{ source: string, names: string[] | null }>
  /** `defineBackend` is called. */
  defines: boolean
  /**
   * The keys of the object `defineBackend` takes, and the keys one level
   * under each (`billing`, `admin`, `admin.reports`). Empty for a call that
   * passes `config` as it is; `null` when the argument is anything else,
   * so nothing can be said.
   */
  options: string[] | null
}

/** The names a binding pattern declares. */
function patternNames(pattern: Node | undefined): string[] {
  if (!pattern) return []
  if (pattern.type === 'Identifier') return [pattern.name as string]
  if (pattern.type === 'ObjectPattern') return (pattern.properties as Node[]).flatMap(entry => patternNames((entry.type === 'RestElement' ? entry.argument : entry.value) as Node))
  if (pattern.type === 'ArrayPattern') return (pattern.elements as Array<Node | null>).flatMap(entry => patternNames(entry ?? undefined))
  if (pattern.type === 'AssignmentPattern') return patternNames(pattern.left as Node)
  if (pattern.type === 'RestElement') return patternNames(pattern.argument as Node)
  return []
}

/** The names a declaration under `export` declares; none for a type. */
function declaredNames(declaration: Node): string[] {
  if (declaration.type === 'VariableDeclaration') return (declaration.declarations as Node[]).flatMap(entry => patternNames(entry.id as Node))
  if (declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration') return patternNames(declaration.id as Node)
  return []
}

/** A specifier's exported name, whether an identifier or a string. */
function exportedName(specifier: Node): string | undefined {
  const exported = specifier.exported as Node | undefined
  return exported?.type === 'Identifier' ? exported.name as string : exported?.type === 'StringLiteral' ? exported.value as string : undefined
}

/** What a module's top-level statements export. Types are left out: Convex deploys values. */
function moduleExports(program: Node): ModuleExports {
  const exports: ModuleExports = { names: [], stars: [], listed: new Map() }
  for (const statement of program.body as Node[]) {
    const source = (statement.source as Node | undefined)?.value as string | undefined
    if (statement.type === 'ExportAllDeclaration' && source && statement.exportKind !== 'type') exports.stars.push(source)
    if (statement.type !== 'ExportNamedDeclaration' || statement.exportKind === 'type') continue
    if (statement.declaration) exports.names.push(...declaredNames(statement.declaration as Node))
    const names = (statement.specifiers as Node[]).filter(specifier => specifier.exportKind !== 'type').flatMap(specifier => exportedName(specifier) ?? [])
    if (source) exports.listed.set(source, [...exports.listed.get(source) ?? [], ...names])
    else exports.names.push(...names)
  }
  return exports
}

/** The program of a parsed file, whichever of the two shapes the parser returned. */
function programOf(parsed: Node): Node {
  return (parsed as { program?: Node }).program ?? parsed
}

/** The file a relative specifier names in the functions directory, or `undefined`. */
function resolved(functionsDir: string, source: string): string | undefined {
  if (!source.startsWith('.')) return undefined
  const base = join(functionsDir, source.replace(/\.[cm]?[jt]s$/, ''))
  return ['.ts', '.js', '.mts', '.mjs', '/index.ts', '/index.js'].map(extension => `${base}${extension}`).find(path => existsSync(path))
}

/** Every name a module exports, its own whole re-exports followed three deep; `null` when it cannot be read. */
function exportedNames(magicast: Magicast, functionsDir: string, source: string, depth = 0): string[] | null {
  const path = resolved(functionsDir, source)
  const text = path === undefined ? undefined : readTextIfPresent(path)
  const parsed = text === undefined ? 'missing' : parse(magicast, text)
  if (typeof parsed === 'string') return null
  const exports = moduleExports(programOf(parsed))
  const names = [...exports.names, ...[...exports.listed.values()].flat()]
  if (depth < 3) {
    for (const star of exports.stars) names.push(...exportedNames(magicast, join(path!, '..'), star, depth + 1) ?? [])
  }
  return names
}

/** The keys an object literal sets, and those one level under each. */
function optionKeys(object: Node): string[] {
  return (object.properties as Node[]).flatMap((entry) => {
    const key = entry.type === 'ObjectProperty' ? keyOf(entry) : undefined
    if (key === undefined) return []
    const value = entry.value as Node
    const under = value.type === 'ObjectExpression' ? (value.properties as Node[]).flatMap(inner => inner.type === 'ObjectProperty' ? keyOf(inner) ?? [] : []) : []
    return [key, ...under.map(inner => `${key}.${inner}`)]
  })
}

/** The first `defineBackend(…)` call's argument, and whether there is a call. */
function definedOptions(program: Node): { defines: boolean, options: string[] | null } {
  let call: Node | undefined
  walk(program, (node) => {
    if (!call && node.type === 'CallExpression' && (node.callee as Node).type === 'Identifier' && (node.callee as Node).name === 'defineBackend') call = node
  })
  if (!call) return { defines: false, options: null }
  const argument = (call.arguments as Node[])[0]
  if (!argument || argument.type === 'Identifier') return { defines: true, options: [] }
  return { defines: true, options: argument.type === 'ObjectExpression' ? optionKeys(argument) : null }
}

/**
 * The app's `backend.ts`, read. `null` when the app has none, and the
 * parser's message when it does not parse.
 */
export async function readBackendFile(rootDir: string): Promise<BackendFile | null | { unreadable: string }> {
  const functionsDir = resolveFunctionsDir(rootDir)
  const text = readTextIfPresent(join(rootDir, functionsDir, `${BACKEND_MODULE}.ts`))
  if (text === undefined) return null
  const magicast = await import('magicast')
  const parsed = parse(magicast, text)
  if (typeof parsed === 'string') return { unreadable: parsed }
  const program = programOf(parsed)
  const exports = moduleExports(program)
  return {
    name: `${functionsDir}/${BACKEND_MODULE}.ts`,
    star: exports.stars.includes(PACKAGED_API),
    listed: exports.listed.get(PACKAGED_API) ?? [],
    exports: [...exports.names, ...[...exports.listed].filter(([source]) => source !== PACKAGED_API).flatMap(([, names]) => names)],
    stars: exports.stars.filter(source => source !== PACKAGED_API).map(source => ({ source, names: exportedNames(magicast, join(rootDir, functionsDir), source) })),
    ...definedOptions(program),
  }
}

/** The file when it read, else `null`: for a caller that only asks what is known. */
export async function backendFileOf(rootDir: string): Promise<BackendFile | null> {
  const file = await readBackendFile(rootDir)
  return file && !('unreadable' in file) ? file : null
}

/** Whether the options set a key (`billing`, `admin.reports`); `false` when they cannot be read. */
export function setsOption(file: BackendFile | null, key: string): boolean {
  return file?.options?.includes(key) ?? false
}
