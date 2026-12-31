/**
 * `backend/backend.ts`, read without running it: whether it re-exports
 * `nuxt-backend/api` whole or as a list, which names it exports itself,
 * which other modules it re-exports whole, and which keys the object it
 * hands `defineBackend` sets. `doctor` reads it for the override rule and
 * the lock, the Nuxt module for the optional domains the app turned on.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolveFunctionsDir } from './functions-dir'
import { BACKEND_MODULE } from './runtime/core/utils/packaged-namespaces'
import { keyOf, type Magicast, type Node, parse, readTextIfPresent, walk } from './source-text'

export { BACKEND_MODULE }

/** The app's own file: `defineBackend` and the star. `init` writes it once. */
export const BACKEND_FILE = `${BACKEND_MODULE}.ts`

/** `backend.ts` in the app's functions directory, as a message names it: `backend/backend.ts`, or the directory `convex.json` names. */
export function backendFileName(rootDir: string): string {
  return `${resolveFunctionsDir(rootDir)}/${BACKEND_FILE}`
}

/** What a deployment that lacks a packaged function is missing, for a message: the star of `backend.ts`, pushed. */
export function keepTheStar(rootDir: string): string {
  return `${backendFileName(rootDir)} must keep \`export * from '${PACKAGED_API}'\`, which exports it; then push the backend (npx nuxt-backend dev, or deploy)`
}

/** The specifier the packaged functions are exported from. */
export const PACKAGED_API = 'nuxt-backend/api'

/** One name of an `export { … } from '<source>'`: `export { getPricing as pricing }` exports `pricing` and takes `getPricing`. */
export interface ListedExport {
  /** The name the file exports, the one Convex deploys. */
  name: string
  /** The name taken from the source. */
  from: string
}

/** What a functions file exports, by how. */
interface ModuleExports {
  /** Names the file exports itself: declarations, `export { a }` and `export { a } from './x'`. */
  names: string[]
  /** The source of each `export * from '<source>'`. */
  stars: string[]
  /** The names of each `export { … } from '<source>'`, by source. */
  listed: Map<string, ListedExport[]>
}

/** What `backend.ts` says. */
export interface BackendFile {
  /** Relative to the app root, `backend/backend.ts`. */
  name: string
  /** `export * from 'nuxt-backend/api'` is there. */
  star: boolean
  /** The packaged functions it exports by name, in place of the star or beside it, each under the name it deploys as. */
  listed: ListedExport[]
  /** The names it exports itself, the list above aside. */
  exports: string[]
  /** Every other module it re-exports whole, each with the names that module exports; `null` for one that could not be read. */
  stars: Array<{ source: string, names: string[] | null }>
  /** `defineBackend` is called. */
  defines: boolean
  /**
   * The keys the object `defineBackend` takes turns on, and those of the
   * objects under it (`billing`, `admin.reports`,
   * `billing.lifecycle.cancelPage`); one set to `false` is left out. A key
   * whose value the file does not spell out (an identifier, a call, an
   * object with a spread) also has a `<key>.*`: more may be set under it.
   * Empty for a call that passes the generated `config` as it is; `null`
   * when the argument itself is anything the file does not spell out, so
   * nothing can be said.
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

/** An identifier's or a string literal's name. */
function nameOf(node: Node | undefined): string | undefined {
  return node?.type === 'Identifier' ? node.name as string : node?.type === 'StringLiteral' ? node.value as string : undefined
}

/** A specifier's exported name, and the name it takes (the same unless renamed with `as`). */
function specifierNames(specifier: Node): ListedExport | undefined {
  const name = nameOf(specifier.exported as Node | undefined)
  return name === undefined ? undefined : { name, from: nameOf(specifier.local as Node | undefined) ?? name }
}

/** What a module's top-level statements export. Types are left out: Convex deploys values. */
function moduleExports(program: Node): ModuleExports {
  const exports: ModuleExports = { names: [], stars: [], listed: new Map() }
  for (const statement of program.body as Node[]) {
    const source = (statement.source as Node | undefined)?.value as string | undefined
    if (statement.type === 'ExportAllDeclaration' && source && statement.exportKind !== 'type') exports.stars.push(source)
    if (statement.type !== 'ExportNamedDeclaration' || statement.exportKind === 'type') continue
    if (statement.declaration) exports.names.push(...declaredNames(statement.declaration as Node))
    const names = (statement.specifiers as Node[]).filter(specifier => specifier.exportKind !== 'type').flatMap(specifier => specifierNames(specifier) ?? [])
    if (source) exports.listed.set(source, [...exports.listed.get(source) ?? [], ...names])
    else exports.names.push(...names.map(entry => entry.name))
  }
  return exports
}

/** The program of a parsed file, whichever of the two shapes the parser returned. */
export function programOf(parsed: Node): Node {
  return (parsed as { program?: Node }).program ?? parsed
}

/** The file a relative specifier names from the directory `dir`, or `undefined`. */
export function sourceAt(dir: string, source: string): string | undefined {
  if (!source.startsWith('.')) return undefined
  const base = join(dir, source.replace(/\.[cm]?[jt]s$/, ''))
  return ['.ts', '.js', '.mts', '.mjs', '/index.ts', '/index.js'].map(extension => `${base}${extension}`).find(path => existsSync(path))
}

/** Every name a module exports, its own whole re-exports followed three deep; `null` when it cannot be read. */
function exportedNames(magicast: Magicast, functionsDir: string, source: string, depth = 0): string[] | null {
  const path = sourceAt(functionsDir, source)
  const text = path === undefined ? undefined : readTextIfPresent(path)
  const parsed = text === undefined ? 'missing' : parse(magicast, text)
  if (typeof parsed === 'string') return null
  const exports = moduleExports(programOf(parsed))
  const names = [...exports.names, ...[...exports.listed.values()].flat().map(entry => entry.name)]
  if (depth < 3) {
    for (const star of exports.stars) names.push(...exportedNames(magicast, join(path!, '..'), star, depth + 1) ?? [])
  }
  return names
}

/** The module `init` writes the generated config to, with or without an extension. */
const CONFIG_MODULE = /^\.\/config\.generated(?:\.[cm]?[jt]s)?$/

/** The local names `config` is imported as from `./config.generated`: the one identifier whose keys are known (none of the domains). */
export function generatedConfigNames(program: Node): Set<string> {
  const names = new Set<string>()
  for (const statement of program.body as Node[]) {
    if (statement.type !== 'ImportDeclaration' || !CONFIG_MODULE.test((statement.source as Node).value as string)) continue
    for (const specifier of statement.specifiers as Node[]) {
      const imported = specifier.imported as Node | undefined
      if (specifier.type === 'ImportSpecifier' && imported?.type === 'Identifier' && imported.name === 'config') names.add((specifier.local as Node).name as string)
    }
  }
  return names
}

/** Whether an expression is the generated `config`, as imported. */
const isGeneratedConfig = (node: Node, config: ReadonlySet<string>): boolean => node.type === 'Identifier' && config.has(node.name as string)

/** What the value of an option says of the keys under it: every key a literal object sets, nothing for another literal, and `*` for what the file does not spell out. */
function keysUnder(value: Node, config: ReadonlySet<string>): string[] {
  if (value.type === 'ObjectExpression') return optionKeys(value, config) ?? ['*']
  return value.type.endsWith('Literal') || value.type === 'ArrayExpression' ? [] : ['*']
}

/**
 * The keys an object literal turns on, and those of the objects under it;
 * `null` when it spreads anything but the generated `config`, whose keys
 * the file does not show.
 */
function optionKeys(object: Node, config: ReadonlySet<string>): string[] | null {
  const keys: string[] = []
  for (const entry of object.properties as Node[]) {
    if (entry.type === 'SpreadElement') {
      if (isGeneratedConfig(entry.argument as Node, config)) continue
      return null
    }
    const key = entry.type === 'ObjectProperty' ? keyOf(entry) : undefined
    if (key === undefined) return null
    const value = entry.value as Node
    if (value.type === 'BooleanLiteral' && value.value === false) continue
    keys.push(key, ...keysUnder(value, config).map(inner => `${key}.${inner}`))
  }
  return keys
}

/** The first `defineBackend(…)` call. */
export function backendCall(program: Node): Node | undefined {
  let call: Node | undefined
  walk(program, (node) => {
    if (!call && node.type === 'CallExpression' && (node.callee as Node).type === 'Identifier' && (node.callee as Node).name === 'defineBackend') call = node
  })
  return call
}

/** The first `defineBackend(…)` call's argument, and whether there is a call. */
function definedOptions(program: Node): { defines: boolean, options: string[] | null } {
  const call = backendCall(program)
  if (!call) return { defines: false, options: null }
  const config = generatedConfigNames(program)
  const argument = (call.arguments as Node[])[0]
  if (!argument || isGeneratedConfig(argument, config)) return { defines: true, options: [] }
  return { defines: true, options: argument.type === 'ObjectExpression' ? optionKeys(argument, config) : null }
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
    exports: [...exports.names, ...[...exports.listed].filter(([source]) => source !== PACKAGED_API).flatMap(([, names]) => names.map(entry => entry.name))],
    stars: exports.stars.filter(source => source !== PACKAGED_API).map(source => ({ source, names: exportedNames(magicast, join(rootDir, functionsDir), source) })),
    ...definedOptions(program),
  }
}

/** The file when it read, else `null`: for a caller that only asks what is known. */
export async function backendFileOf(rootDir: string): Promise<BackendFile | null> {
  const file = await readBackendFile(rootDir)
  return file && !('unreadable' in file) ? file : null
}

/**
 * Whether the options turn a key on (`billing`, `admin.reports`): `null` when
 * that cannot be known (no file read, or options the file does not spell
 * out). A caller reads `null` as "maybe on": it serves what the key turns on
 * and warns about nothing the key would leave out.
 */
export function setsOption(file: BackendFile | null, key: string): boolean | null {
  if (!file?.options) return null
  if (file.options.includes(key)) return true
  // Set somewhere the file does not show: `lifecycle: billingLifecycle`.
  const parents = key.split('.').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('.'))
  return parents.some(parent => file.options!.includes(`${parent}.*`)) ? null : false
}
