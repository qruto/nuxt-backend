import { backendCall, generatedConfigNames, PACKAGED_API, programOf } from './backend-file'
import { applyEdits, type Edit, keyOf, type Magicast, type Node, parse, type SourceText, sourceText, walk } from './source-text'

// `backend.ts`, edited: an entry added to the options `defineBackend` takes,
// with the imports it reads (`add billing`, `eject email:<name>`), and the
// star rewritten as a list (`eject api`). A file this cannot edit safely is
// left alone.

/** An import to add: `import <name> from '<from>'`, or with `named`, `import { <name> } from '<from>'`. */
export interface BackendImport {
  name: string
  from: string
  named?: boolean
}

/** Whether a file already uses `name` for something of its own: an import of that name would clash with it. Keys and members of that name do not count. */
function usesName(program: Node, name: string): boolean {
  let used = false
  walk(program, (node, parent) => {
    if (node.type !== 'Identifier' || node.name !== name) return
    const label = !parent?.computed && !parent?.shorthand && (parent?.key === node || parent?.property === node)
    if (!label) used = true
  })
  return used
}

/** The line break and indent an object's entries are on, or `undefined` for an object on one line. */
const entryLine = (code: string, entry: Node): string | undefined => /\n[ \t]*$/.exec(code.slice(0, entry.start as number))?.[0]

/** `text` as a new entry of an object literal: the first, or the last. */
function entryEdit(code: string, object: Node, text: string, place: 'first' | 'last'): Edit {
  const entries = object.properties as Node[]
  const inside = (object.start as number) + 1
  if (entries.length === 0) return { start: inside, end: inside, text: ` ${text}${/^\s/.test(code.slice(inside)) ? '' : ' '}` }
  const entry = place === 'first' ? entries[0]! : entries.at(-1)!
  const line = entryLine(code, entry) ?? ' '
  const at = place === 'first' ? inside : entry.end as number
  return { start: at, end: at, text: place === 'first' ? `${line}${text},` : `,${line}${text}` }
}

/** An object literal's entry by name; `null` when something in it hides its keys (a spread, a computed key). */
function entryOf(object: Node, name: string, known: (entry: Node) => boolean): Node | undefined | null {
  const entries = object.properties as Node[]
  if (entries.some(entry => !known(entry) && (entry.type === 'SpreadElement' || keyOf(entry) === undefined))) return null
  return entries.find(entry => keyOf(entry) === name)
}

/** The edit that puts an entry at `path` of the options, or `undefined` when they are not spelled out here, or hold it. */
function optionEdit(code: string, call: Node, { path, key, text }: BackendOption, config: ReadonlySet<string>): Edit | undefined {
  const isConfig = (node: Node) => node.type === 'Identifier' && config.has(node.name as string)
  const under = (keys: readonly string[]) => keys.reduceRight((inner, name) => `${name}: { ${inner} }`, text)
  const options = (call.arguments as Node[])[0]
  if (options && isConfig(options)) return { start: options.start as number, end: options.end as number, text: `{ ...${options.name as string}, ${under(path)} }` }
  let object = options
  for (const [depth, name] of [...path, key].entries()) {
    if (object?.type !== 'ObjectExpression') return undefined
    const entry = entryOf(object, name, entry => depth === 0 && entry.type === 'SpreadElement' && isConfig(entry.argument as Node))
    if (entry === null) return undefined
    // After the spread of `config` at the top, which would win over an entry before it.
    if (!entry) return entryEdit(code, object, under(path.slice(depth)), depth === 0 ? 'last' : 'first')
    object = entry.value as Node | undefined
  }
  return undefined
}

/** One entry of the options: `text`, whose name is `key`, in the object at `path` (`['email', 'templates']`). */
export interface BackendOption {
  path: readonly string[]
  key: string
  text: string
}

/** The text with `edits` applied, or `false` when it comes out as something that does not parse. */
function edited(magicast: Magicast, source: SourceText, edits: readonly Edit[]): string | false {
  const code = applyEdits(source, edits)
  return typeof parse(magicast, code.replace(/\r\n/g, '\n')) === 'string' ? false : `${source.bom ? '\uFEFF' : ''}${code}`
}

/**
 * `backend.ts`'s text with an option added to `defineBackend`, and what it
 * imports: the same text when it imports the first of them already, `false`
 * when the file has a shape this cannot edit safely. The caller then names
 * the lines to add.
 */
export async function addBackendOption(text: string, option: BackendOption, imports: readonly BackendImport[]): Promise<string | false> {
  const source = sourceText(text)
  const magicast = await import('magicast')
  const parsed = parse(magicast, source.code)
  if (typeof parsed === 'string') return false
  const program = programOf(parsed)
  const statements = (program.body as Node[]).filter(statement => statement.type === 'ImportDeclaration')
  if (statements.some(statement => ((statement.source as Node).value as string).replace(/\.[cm]?[jt]s$/, '') === imports[0]?.from)) return text
  const call = backendCall(program)
  const edit = call && !imports.some(({ name }) => usesName(program, name)) ? optionEdit(source.code, call, option, generatedConfigNames(program)) : undefined
  if (!edit) return false
  const lines = imports.map(importLine).join('\n')
  const last = statements.at(-1)
  const at = last ? last.end as number : 0
  return edited(magicast, source, [{ start: at, end: at, text: last ? `\n${lines}` : `${lines}\n` }, edit])
}

/** `backend.ts`'s text with `export * from 'nuxt-backend/api'` as the list of `names`; `false` when it has no such line, or does not parse. */
export async function listPackagedFunctions(text: string, names: readonly string[]): Promise<string | false> {
  const source = sourceText(text)
  const magicast = await import('magicast')
  const parsed = parse(magicast, source.code)
  if (typeof parsed === 'string') return false
  const star = (programOf(parsed).body as Node[]).find(statement => statement.type === 'ExportAllDeclaration' && statement.exportKind !== 'type' && (statement.source as Node).value === PACKAGED_API)
  if (!star) return false
  const list = `export {\n${names.map(name => `  ${name},`).join('\n')}\n} from '${PACKAGED_API}'`
  return edited(magicast, source, [{ start: star.start as number, end: star.end as number, text: list }])
}

/** An import as a line of code. */
export const importLine = ({ name, from, named }: BackendImport): string => `import ${named ? `{ ${name} }` : name} from '${from}'`
