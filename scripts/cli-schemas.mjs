#!/usr/bin/env node
/**
 * The JSON Schema of what each command prints under `--json`, read from the
 * types the command's `run` returns: `Envelope` (src/cli/contract.ts), with
 * the command's own data in it, and their doc comments as descriptions. The
 * site serves them at /schemas/<command>.json, the URL an envelope carries.
 *
 *   node scripts/cli-schemas.mjs          write every schema (part of `pnpm generate`)
 *   node scripts/cli-schemas.mjs --check  fail when one is stale
 *
 * test/docs/cli-schemas.test.ts runs the same check in the docs tests.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('..', import.meta.url))
const CLI = join(root, 'src/cli')
const OUT = join(root, 'website/public/schemas')
const SITE = 'https://nuxt-backend.dev/schemas'

const sources = directory => readdirSync(directory, { recursive: true }).filter(file => file.endsWith('.ts')).map(file => join(directory, file))

/** The CLI's program, with its checker. */
function load() {
  const program = ts.createProgram(sources(CLI), {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    allowImportingTsExtensions: true,
    resolveJsonModule: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: ['node'],
  })
  return { program, checker: program.getTypeChecker() }
}

/** A doc comment on one line, its `{@link Name}` as the name. */
function described(symbol, checker) {
  const text = ts.displayPartsToString(symbol?.getDocumentationComment(checker)).replace(/\{@link\s+([^}\s]+)(?:\s[^}]*)?\}/g, '`$1`').replace(/\s+/g, ' ').trim()
  return text ? { description: text } : {}
}

/** Types as JSON Schema: each named object once, under `$defs`, where it is written down once. */
function converter(checker) {
  const defs = {}

  const object = (type) => {
    const index = checker.getIndexTypeOfType(type, ts.IndexKind.String)
    const properties = {}
    const required = []
    for (const symbol of checker.getPropertiesOfType(type)) {
      const optional = Boolean(symbol.flags & ts.SymbolFlags.Optional)
      const value = checker.getTypeOfSymbol(symbol)
      properties[symbol.name] = { ...described(symbol, checker), ...schemaOf(optional ? checker.getNonNullableType(value) === value ? value : withoutUndefined(value) : value) }
      if (!optional) required.push(symbol.name)
    }
    return { type: 'object', required, properties, additionalProperties: index ? schemaOf(index) : false }
  }

  const named = (type) => {
    const symbol = type.aliasSymbol ?? type.getSymbol()
    if (!symbol || symbol.name === '__type' || symbol.name === '__object' || type.aliasTypeArguments?.length) return object(type)
    const { name } = symbol
    if (!defs[name]) {
      defs[name] = {}
      defs[name] = { ...described(symbol, checker), ...object(type) }
    }
    return { $ref: `#/$defs/${name}` }
  }

  const union = (types) => {
    const members = types.filter(type => !(type.flags & ts.TypeFlags.Undefined))
    const literals = members.filter(type => type.isStringLiteral() || type.isNumberLiteral()).map(type => type.value).sort()
    const booleans = members.filter(type => type.flags & ts.TypeFlags.BooleanLiteral)
    // `null` last, as the types spell it; the literals by name, since the checker's order follows the files it read first.
    const rest = members.filter(type => !(type.isStringLiteral() || type.isNumberLiteral() || type.flags & ts.TypeFlags.BooleanLiteral)).sort((a, b) => Number(Boolean(a.flags & ts.TypeFlags.Null)) - Number(Boolean(b.flags & ts.TypeFlags.Null)))
    const options = [
      ...literals.length ? [literals.length === 1 ? { const: literals[0] } : { enum: literals }] : [],
      ...booleans.length === 2 ? [{ type: 'boolean' }] : booleans.map(type => ({ const: checker.typeToString(type) === 'true' })),
      ...rest.map(schemaOf),
    ]
    if (options.length === 1) return options[0]
    // `string | null` as JSON Schema says it.
    if (options.every(option => Object.keys(option).length === 1 && typeof option.type === 'string')) return { type: options.map(option => option.type) }
    return { anyOf: options }
  }

  const withoutUndefined = type => ({ isUnion: () => true, types: type.isUnion() ? type.types : [type] })

  function schemaOf(type) {
    if (type.isUnion()) return union(type.types)
    if (type.isStringLiteral() || type.isNumberLiteral()) return { const: type.value }
    const { flags } = type
    if (flags & ts.TypeFlags.BooleanLiteral) return { const: checker.typeToString(type) === 'true' }
    if (flags & ts.TypeFlags.StringLike) return { type: 'string' }
    if (flags & ts.TypeFlags.NumberLike) return { type: 'number' }
    if (flags & ts.TypeFlags.Null) return { type: 'null' }
    if (checker.isArrayType(type) || checker.isTupleType(type)) return { type: 'array', items: union([...new Set(checker.getTypeArguments(type))]) }
    if (flags & ts.TypeFlags.Unknown) return {}
    if (flags & ts.TypeFlags.Object || type.isIntersection()) return named(type)
    throw new Error(`cli-schemas: no JSON Schema for the type ${checker.typeToString(type)}`)
  }

  return { defs, schemaOf }
}

/** Every `withContract('<path>', contract, { run })` of the CLI: the path, and the type of the `data` its `run` returns. */
function commandsOf({ program, checker }) {
  const commands = new Map()
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.expression.getText() === 'withContract' && ts.isStringLiteral(node.arguments[0])) {
      const run = checker.getPropertyOfType(checker.getTypeAtLocation(node.arguments[2]), 'run')
      const [signature] = checker.getSignaturesOfType(checker.getTypeOfSymbolAtLocation(run, node), ts.SignatureKind.Call)
      const outcome = checker.getAwaitedType(signature.getReturnType())
      const data = (outcome.isUnion() ? outcome.types : [outcome]).map(type => checker.getPropertyOfType(type, 'data')).filter(Boolean).map(symbol => checker.getTypeOfSymbolAtLocation(symbol, node))
      commands.set(node.arguments[0].text, data)
    }
    ts.forEachChild(node, visit)
  }
  for (const file of sources(CLI)) visit(program.getSourceFile(file))
  if (commands.size === 0) throw new Error('cli-schemas: found no command in src/cli')
  return commands
}

/** The exported interface `Envelope`, as the checker sees it. */
function envelopeType({ program, checker }) {
  const contract = checker.getSymbolAtLocation(program.getSourceFile(join(CLI, 'contract.ts')))
  return checker.getDeclaredTypeOfSymbol(checker.getExportsOfModule(contract).find(symbol => symbol.name === 'Envelope'))
}

/** One command's schema: the envelope, with `schema`, `command` and `data` as this command writes them. */
function schemaFor(path, data, loaded) {
  const { checker } = loaded
  const { defs, schemaOf } = converter(checker)
  const $id = `${SITE}/${path.replaceAll(' ', '-')}.json`
  const own = { schema: () => ({ const: $id }), command: () => ({ const: path }), data: () => schemaOf({ isUnion: () => true, types: [checker.getNullType(), ...data.flatMap(type => type.isUnion() ? type.types : [type]).filter(type => !(type.flags & ts.TypeFlags.Null))] }) }
  const properties = {}
  for (const symbol of checker.getPropertiesOfType(envelopeType(loaded))) {
    properties[symbol.name] = { ...described(symbol, checker), ...own[symbol.name]?.() ?? schemaOf(checker.getTypeOfSymbol(symbol)) }
  }
  const command = path === 'nuxt-backend' ? path : `nuxt-backend ${path}`
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id,
    title: `${command} --json`,
    description: path === 'nuxt-backend' ? 'What the CLI prints under `--json` when a line names no command it has.' : `What \`npx ${command} --json\` prints.`,
    type: 'object',
    required: Object.keys(properties),
    properties,
    additionalProperties: false,
    $defs: Object.fromEntries(Object.entries(defs).sort(([a], [b]) => a < b ? -1 : 1)),
  }
}

/** Every schema by its file name. */
export function cliSchemas() {
  const loaded = load()
  const commands = new Map([['nuxt-backend', []], ...commandsOf(loaded)])
  return new Map([...commands].sort(([a], [b]) => a < b ? -1 : 1).map(([path, data]) => [`${path.replaceAll(' ', '-')}.json`, `${JSON.stringify(schemaFor(path, data, loaded), null, 2)}\n`]))
}

/** The published files that differ from the code: stale, missing, or of a command that is gone. */
export function staleSchemas(schemas = cliSchemas()) {
  const published = readdirSync(OUT)
  return [
    ...[...schemas].filter(([file, text]) => !published.includes(file) || readFileSync(join(OUT, file), 'utf8') !== text).map(([file]) => file),
    ...published.filter(file => !schemas.has(file)),
  ]
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  mkdirSync(OUT, { recursive: true })
  const schemas = cliSchemas()
  const stale = staleSchemas(schemas)
  if (process.argv.includes('--check')) {
    if (stale.length) {
      console.error(`cli-schemas: stale, run \`pnpm cli:schemas\`:\n${stale.map(file => `  website/public/schemas/${file}`).join('\n')}`)
      process.exit(1)
    }
  }
  else {
    for (const file of stale) {
      if (schemas.has(file)) writeFileSync(join(OUT, file), schemas.get(file))
      else rmSync(join(OUT, file))
    }
  }
  console.log(`cli-schemas: ${schemas.size} schemas, ${stale.length} changed`)
}
