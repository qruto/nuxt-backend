import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// Composables are headless or domain, never both. A domain composable reads
// and acts on one domain and calls no other; a headless one returns what
// one component renders, and may compose domain composables to do it. So a
// composable that another composable calls must not itself call one: the
// call graph is one level deep. A function of the same file, such as
// `usePricing`'s `useDetectedCurrency`, is a local helper, not a call
// between composables.

/**
 * The one composable two levels deep, until the billing shapes change:
 * `useBillingSection` composes `usePlanChange`, which composes `useBilling`,
 * `usePricing` and `useCampaign`. `usePlanChange` folds into
 * `useBilling().changePlan` and `usePricingTable` then, and leaves this list.
 */
const PENDING = new Set(['usePlanChange'])

const ROOT = resolve(import.meta.dirname, '../..')
const RUNTIME = join(ROOT, 'src/runtime')

/** Every file of a domain's `composables/` folder (`core` is infrastructure, not a domain). */
function composableFiles(): string[] {
  return readdirSync(RUNTIME, { withFileTypes: true })
    .filter(domain => domain.isDirectory() && domain.name !== 'core')
    .flatMap((domain) => {
      const folder = join(RUNTIME, domain.name, 'composables')
      try {
        return readdirSync(folder).filter(name => name.endsWith('.ts')).map(name => join(folder, name))
      }
      catch {
        return []
      }
    })
}

/** A call from one composable to another: `from` in `fromFile` calls `to`, declared in `toFile`. */
interface Call { from: string, fromFile: string, to: string, toFile: string }

/** The calls between composables of different files, read from the sources. */
function callsBetweenComposables(): Call[] {
  const files = new Set(composableFiles())
  const calls: Call[] = []
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    // Where each imported name comes from, as a source file.
    const imported = new Map<string, string>()
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
      const target = statement.moduleSpecifier.text
      if (!target.startsWith('.')) continue
      const path = `${resolve(dirname(file), target)}.ts`
      for (const element of statement.importClause?.namedBindings && ts.isNamedImports(statement.importClause.namedBindings) ? statement.importClause.namedBindings.elements : []) {
        imported.set(element.name.text, path)
      }
    }
    const visit = (node: ts.Node, owner: string | undefined): void => {
      let current = owner
      if (ts.isFunctionDeclaration(node) && node.name && node.parent === source) current = node.name.text
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^use[A-Z]/.test(node.expression.text) && current && /^use[A-Z]/.test(current)) {
        const toFile = imported.get(node.expression.text)
        if (toFile && files.has(toFile) && toFile !== file) calls.push({ from: current, fromFile: file, to: node.expression.text, toFile })
      }
      ts.forEachChild(node, child => visit(child, current))
    }
    visit(source, undefined)
  }
  return calls
}

describe('composable calls', () => {
  const calls = callsBetweenComposables()

  it('finds the composables that compose others', () => {
    // A guard on the reader: were it to find nothing, the rule below would hold vacuously.
    const callers = new Set(calls.map(call => call.from))
    expect(callers.size).toBeGreaterThanOrEqual(10)
    expect(callers).toContain('useGiftList')
  })

  it('stay one level deep: a composable another one calls calls none itself', () => {
    const called = new Set(calls.map(call => call.to))
    const deeper = calls
      .filter(call => called.has(call.from) && !PENDING.has(call.from))
      .map(call => `${call.from} (${relative(ROOT, call.fromFile)}) calls ${call.to}, and is called by ${calls.filter(other => other.to === call.from).map(other => other.from).join(', ')}`)
    expect(deeper).toEqual([])
  })

  it('keeps no exception that no longer applies', () => {
    const called = new Set(calls.map(call => call.to))
    const stale = [...PENDING].filter(name => !(called.has(name) && calls.some(call => call.from === name)))
    expect(stale).toEqual([])
  })
})
