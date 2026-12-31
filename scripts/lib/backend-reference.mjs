/**
 * What an app's own backend code calls, and what its composables' calls
 * answer, for the core skill's `references/backend.md`:
 *
 * - the methods of what `defineBackend` returns (`backend.billing.requireQuota`),
 *   each with its signature and its doc comment's first sentence, read from
 *   the `Backend` interface in src/convex/server.ts;
 * - every public packaged function (`api.backend.getCredits`), with what it
 *   takes and answers, read from the validators of the built instance.
 *
 * An agent that knows a name and not its shape guesses the shape: each entry
 * is one line that a search for the name finds whole.
 */
import ts from 'typescript'
import { blocks, code, list } from '../docs-lookups/markdown.mjs'
import { docOf, docText, firstSentence, membersOf, typeDeclaration } from './surface.mjs'

const SERVER = 'src/convex/server.ts'

/** Members of a domain that are the package's own wiring: its deployed functions, listed apart, the handlers `backend.routes()` mounts, and what one domain hands another. */
const WIRING = new Set(['api', 'component', 'createAuth', 'gate', 'internals', 'lifecycle', 'preferences', 'webhookHandler'])

const printer = ts.createPrinter({ removeComments: true })

/** A node's source on one line, its comments dropped. */
const sourceText = node => printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile()).replace(/\s+/g, ' ').replace(/; \}/g, ' }').replace(/;$/, '')

/** A callable member as it is called, `requireQuota(ctx: …, quota: string): Promise<Quota>`, or `undefined` for one that is no function. */
function signature(member) {
  const callable = ts.isMethodSignature(member) ? member : member.type && ts.isFunctionTypeNode(member.type) ? member.type : undefined
  if (!callable) return undefined
  const generics = callable.typeParameters ? `<${callable.typeParameters.map(sourceText).join(', ')}>` : ''
  return `${generics}(${callable.parameters.map(sourceText).join(', ')}): ${callable.type ? sourceText(callable.type) : 'void'}`
}

/** The first sentence over a member, or over the function its doc comment points at (`{@inheritDoc defineRetention}`). */
function summaryOf(file, member) {
  const doc = docText(member)
  const [, inherited] = doc.match(/^\{@inheritDoc (\w+)\}$/) ?? []
  return firstSentence(inherited ? docOf(file, inherited) : doc)
}

/** The methods under one member of the backend: its own, and those of the objects it holds (`access.waitlist`), by path. */
function methodsUnder({ file, member }, path) {
  const name = member.name.getText()
  if (WIRING.has(name)) return []
  const own = signature(member)
  if (own) return [{ call: `${path}.${name}${own}`, doc: summaryOf(file, member) }]
  return member.type ? membersOf(file, member.type).flatMap(inner => methodsUnder(inner, `${path}.${name}`)) : []
}

/** Each domain of what `defineBackend` returns that has methods, with them: `{ domain, methods: [{ call, doc }] }`. */
export function backendMethods() {
  const { file, statement } = typeDeclaration(SERVER, 'Backend')
  const domains = statement.members
    .map(member => ({ domain: member.name.getText(), methods: methodsUnder({ file, member }, 'backend') }))
    .filter(({ methods }) => methods.length > 0)
  if (domains.length === 0) throw new Error(`backend-reference: found no methods on the Backend interface in ${SERVER}`)
  return domains
}

/** The fields of an object validator as a TypeScript object type. A page's options are Convex's own type, under its name. */
function objectType(fields) {
  const entries = Object.entries(fields).map(([name, { fieldType, optional }]) => `${name}${optional ? '?' : ''}: ${name === 'paginationOpts' ? 'PaginationOptions' : validatorType(fieldType)}`)
  return entries.length > 0 ? `{ ${entries.join(', ')} }` : '{}'
}

/** How each kind of exported validator reads as a type; any other kind is its own name (`string`, `null`). */
const TYPES = {
  id: () => 'string',
  bytes: () => 'ArrayBuffer',
  bigint: () => 'bigint',
  literal: ({ value }) => typeof value === 'string' ? `'${value}'` : String(value),
  array: ({ value }) => value.type === 'union' ? `(${validatorType(value)})[]` : `${validatorType(value)}[]`,
  record: ({ keys, values }) => `Record<${validatorType(keys)}, ${validatorType(values.fieldType)}>`,
  union: ({ value }) => value.map(validatorType).join(' | '),
  object: ({ value }) => objectType(value),
}

/** An exported validator (`exportArgs()`, `exportReturns()`, parsed) as a TypeScript type. */
export function validatorType(json) {
  return TYPES[json.type]?.(json) ?? json.type
}

/** A public function as it is called: `getFileUrl({ storageId: string }): string | null`. */
function functionCall({ name, takes, answers }) {
  const args = validatorType(JSON.parse(takes))
  const returns = JSON.parse(answers)
  return `${name}(${args === '{}' ? '' : args}): ${returns ? validatorType(returns) : 'any'}`
}

/** One domain's public functions, each with the key it needs when that is not its domain's own. */
const functionLines = rows => list(rows.map(row => `${row.kind} ${code(functionCall(row))}${row.needs && row.needs !== row.domain ? `, with the ${code(row.needs)} key` : ''}`))

/** The text of `references/backend.md`, from the packaged functions' rows (`readFunctionRows()`). */
export function backendReference(rows, generatedBy) {
  const functions = [...Map.groupBy(rows.filter(row => row.visibility === 'public'), row => row.domain)]
  return `${blocks(
    `<!-- ${generatedBy} -->`,
    '# The backend: methods and shapes',
    'What your own functions call on `backend`, and what each packaged function takes and answers. Every entry is one line: search for the name. The file ships inside the package, so it describes exactly the version in `node_modules`.',
    '## Methods of `backend`',
    '`backend` is what `defineBackend()` returns in `backend/backend.ts`. The name of a `ctx` type says where a method runs: `…WriteCtx` and `RunMutationCtx` in a mutation or an action, `…ReadCtx` and `RunQueryCtx` in a query too, `…ActionCtx` in an action only. The other types are in `node_modules/nuxt-backend/dist/convex/`. `billing`, `ai`, `referrals` and `presence` refuse with `unavailable` until `defineBackend` has that key.',
    'Three members come whole from elsewhere. `backend.functions` has the builders `user`, `member` and `admin`. `backend.limits` is a `RateLimiter` of `@convex-dev/rate-limiter`, and `backend.workflows` a `WorkflowManager` of `@convex-dev/workflow`.',
    backendMethods().map(({ domain, methods }) => blocks(`### ${code(`backend.${domain}`)}`, list(methods.map(({ call, doc }) => `${code(call)}${doc ? `: ${doc}` : ''}`)))),
    '## Packaged functions',
    'The public functions `export * from \'nuxt-backend/api\'` deploys, as `api.backend.<name>`. The composables call them for you.',
    functions.map(([domain, list]) => blocks(`### ${domain}`, functionLines(list))),
  )}\n`
}
