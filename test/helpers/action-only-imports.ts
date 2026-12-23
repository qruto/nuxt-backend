import ts from 'typescript'

// Which `import()` calls a Convex query or mutation can reach. Convex runs
// `import()` in actions only: from a query or a mutation it fails with
// "dynamic module import unsupported", on a deployment and never under
// convex-test. So this reads the sources as the type checker does, from each
// query's and mutation's handler through every function it names.

const REGISTRARS = new Set(['query', 'mutation', 'internalQuery', 'internalMutation', 'queryGeneric', 'mutationGeneric', 'internalQueryGeneric', 'internalMutationGeneric'])
const ACTIONS = new Set(['action', 'internalAction', 'actionGeneric', 'internalActionGeneric', 'httpAction', 'httpActionGeneric'])

/** An `import()` a query or a mutation reaches: the handler it starts from, and the functions between. */
export interface ReachedImport {
  /** The module imported. */
  module: string
  /** The file and the function's names, from the handler to the one that imports. */
  path: string[]
}

const nameOf = (node: ts.Node | undefined): string | undefined => node && (ts.isIdentifier(node) || ts.isStringLiteral(node)) ? node.text : undefined

/** The last name of a call's callee: `query` of `fn.query(…)`. */
const calleeOf = (call: ts.CallExpression): string | undefined => ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : nameOf(call.expression)

/** The `handler` of a registration's options. */
function handlerOf(call: ts.CallExpression): ts.Node | undefined {
  const options = call.arguments.at(-1)
  if (!options || !ts.isObjectLiteralExpression(options)) return undefined
  const handler = options.properties.find(property => nameOf(property.name) === 'handler')
  return handler && ts.isPropertyAssignment(handler) ? handler.initializer : handler
}

/** Visit a node and all below it; `false` from `visit` leaves out what is below. */
function walk(node: ts.Node, visit: (node: ts.Node) => unknown): void {
  if (visit(node) === false) return
  ts.forEachChild(node, child => walk(child, visit))
}

/**
 * Every `import()` a query or a mutation of `files` can reach.
 *
 * @param program - The program the files are part of.
 * @param files - The files to read: a function outside them is not followed.
 * @param actionOnly - Calls a mutation's path names but only an action makes, as `<function> > <function>`: a parameter decides, which no graph reads.
 */
export function importsReached(program: ts.Program, files: readonly ts.SourceFile[], actionOnly: ReadonlySet<string> = new Set()): ReachedImport[] {
  const checker = program.getTypeChecker()
  const own = new Set(files)

  // An interface's member, and the object literals' members that implement it.
  const implementations = new Map<ts.Declaration, ts.Node[]>()
  const roots: Array<{ handler: ts.Node, name: string }> = []
  for (const file of files) {
    walk(file, (node) => {
      if (ts.isObjectLiteralExpression(node)) {
        const type = checker.getContextualType(node)
        for (const property of type ? node.properties : []) {
          const name = nameOf(property.name)
          for (const declaration of (name && type!.getProperty(name)?.declarations) || []) {
            implementations.set(declaration, [...(implementations.get(declaration) ?? []), property])
          }
        }
      }
      if (ts.isCallExpression(node) && REGISTRARS.has(calleeOf(node) ?? '')) {
        const handler = handlerOf(node)
        const label = nameOf(node.arguments[0]) ?? (ts.isVariableDeclaration(node.parent) ? nameOf(node.parent.name) : undefined) ?? 'a handler'
        if (handler) roots.push({ handler, name: `${file.fileName.split('/src/convex/').at(-1)}: ${label}` })
      }
    })
  }

  /** What a declaration runs: the value it names, followed through shorthands, aliases and destructuring. */
  const seenSymbols = new Map<ts.Symbol, ts.Node[]>()
  const bodiesOf = (symbol: ts.Symbol | undefined): ts.Node[] => {
    if (!symbol) return []
    const known = seenSymbols.get(symbol)
    if (known) return known
    const bodies: ts.Node[] = []
    seenSymbols.set(symbol, bodies)
    if (symbol.flags & ts.SymbolFlags.Alias) bodies.push(...bodiesOf(checker.getAliasedSymbol(symbol)))
    for (const declaration of symbol.declarations ?? []) {
      if (ts.isShorthandPropertyAssignment(declaration)) bodies.push(...bodiesOf(checker.getShorthandAssignmentValueSymbol(declaration)))
      else if (ts.isBindingElement(declaration)) {
        const name = nameOf(declaration.propertyName ?? declaration.name)
        if (name) bodies.push(...bodiesOf(checker.getTypeAtLocation(declaration.parent).getProperty(name)))
      }
      else if (!own.has(declaration.getSourceFile())) continue
      else if (ts.isFunctionLike(declaration) && 'body' in declaration && declaration.body) bodies.push(declaration)
      else if ((ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration)) && declaration.initializer) bodies.push(declaration.initializer)
      for (const member of implementations.get(declaration) ?? []) {
        if (ts.isShorthandPropertyAssignment(member)) bodies.push(...bodiesOf(checker.getShorthandAssignmentValueSymbol(member)))
        else bodies.push(ts.isPropertyAssignment(member) ? member.initializer : member)
      }
    }
    return bodies
  }

  /** What one body imports and names, read once however many handlers reach it. */
  const read = new Map<ts.Node, { imports: string[], names: Array<{ name: string, bodies: ts.Node[] }> }>()
  const contentsOf = (body: ts.Node) => {
    const known = read.get(body)
    if (known) return known
    const contents: { imports: string[], names: Array<{ name: string, bodies: ts.Node[] }> } = { imports: [], names: [] }
    read.set(body, contents)
    walk(body, (node) => {
      // An action defined in a function the handler names is no call of the handler's.
      if (ts.isTypeNode(node) || (ts.isCallExpression(node) && ACTIONS.has(calleeOf(node) ?? ''))) return false
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) contents.imports.push(nameOf(node.arguments[0]) ?? 'a computed module')
      if (!ts.isIdentifier(node) || (ts.isPropertyAssignment(node.parent) && node.parent.name === node)) return
      const symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node)
      const bodies = bodiesOf(symbol)
      if (bodies.length > 0) contents.names.push({ name: node.text, bodies })
    })
    return contents
  }

  const reached = new Map<string, ReachedImport>()
  for (const { handler, name } of roots) {
    const seen = new Set<ts.Node>([handler])
    const queue = [{ body: handler, path: [name] }]
    for (const { body, path } of queue) {
      const { imports, names } = contentsOf(body)
      for (const module of imports) {
        const key = `${path.at(-1)} ${module}`
        if (!reached.has(key)) reached.set(key, { module, path })
      }
      for (const next of names) {
        if (actionOnly.has(`${path.at(-1)} > ${next.name}`)) continue
        for (const target of next.bodies) {
          if (seen.has(target)) continue
          seen.add(target)
          queue.push({ body: target, path: [...path, next.name] })
        }
      }
    }
  }
  return [...reached.values()]
}
