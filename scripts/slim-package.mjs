#!/usr/bin/env node
/**
 * Takes out of a finished build what only a checkout reads, just before it is
 * packed (`prepack`). Local builds keep all of it: test coverage reads through
 * the source maps to `src/convex`, and the types are checked whole.
 *
 * - The JavaScript source maps under `dist/convex`, with the comment that
 *   links each: they map tsc's readable output back to the same code.
 * - The comments of the JavaScript there. The declarations beside it carry
 *   the doc comments, where an editor reads them.
 * - The declarations no app reaches (scripts/lib/package-types.mjs), and the
 *   `X.vue.d.ts` beside each `X.d.vue.ts`: TypeScript reads the second name
 *   first, and Volar only that one.
 * - The indentation of the messages under `dist/runtime/locales`, which only
 *   an app's bundler reads.
 *
 * Usage: node scripts/slim-package.mjs
 */
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { declarations, reachDeclarations } from './lib/package-types.mjs'

const rootDir = fileURLToPath(new URL('..', import.meta.url))

/** `source` without its line and doc comments, found by the parser so that a string or a pattern that looks like one stays. A plain block comment stays too: a bundler reads those (`@__PURE__`). */
function withoutComments(source) {
  const file = ts.createSourceFile('file.js', source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  const comments = new Map()
  const visit = (node) => {
    for (const ranges of [ts.getLeadingCommentRanges(source, node.getFullStart()), ts.getTrailingCommentRanges(source, node.end)]) {
      for (const { pos, end } of ranges ?? []) if (/^\/(?:\/|\*\*)/.test(source.slice(pos, pos + 3))) comments.set(pos, end)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  let out = ''
  let at = 0
  for (const [pos, end] of [...comments].sort(([a], [b]) => a - b)) {
    const lineStart = source.lastIndexOf('\n', pos - 1) + 1
    const rest = /^[ \t]*(?:\n|$)/.exec(source.slice(end))
    const alone = rest && !source.slice(lineStart, pos).trim()
    // Alone on its lines it goes with them; at the end of a line of code, with the blanks before it.
    out += alone ? source.slice(at, Math.max(at, lineStart)) : rest ? source.slice(at, pos).replace(/[ \t]+$/, '') : source.slice(at, pos)
    at = alone ? end + rest[0].length : end
  }
  return out + source.slice(at)
}

const convex = join(rootDir, 'dist', 'convex')
for (const name of readdirSync(convex, { recursive: true, encoding: 'utf8' })) {
  const file = join(convex, name)
  if (name.endsWith('.map')) rmSync(file)
  else if (name.endsWith('.js')) writeFileSync(file, withoutComments(readFileSync(file, 'utf8')))
}

const { reached } = reachDeclarations(rootDir)
for (const file of declarations(rootDir)) if (!reached.has(file)) rmSync(join(rootDir, file))

const locales = join(rootDir, 'dist', 'runtime', 'locales')
for (const name of readdirSync(locales)) writeFileSync(join(locales, name), JSON.stringify(JSON.parse(readFileSync(join(locales, name), 'utf8'))))
