#!/usr/bin/env node
/**
 * Builds the Convex half of the package: `src/convex/**` → `dist/convex/**`
 * (JS + declarations) through `tsconfig.convex-component.build.json`, then
 * bumps the mtime of the website's `backend/convex.config.ts`.
 *
 * The touch is for the running `convex dev` (website): it watches the app's
 * own `backend/` tree, not `dist/`, so a rebuilt component would otherwise not
 * be re-pushed until some app file happened to change. Touching the app's
 * `convex.config.ts` — the file that mounts the component — is the smallest
 * change that re-triggers a push. Skipped when the file is absent.
 *
 * A script rather than an inline `node -e` in package.json: that one-liner
 * needed shell quoting that differs between sh and cmd.exe, so it broke on
 * Windows. `execFileSync` with an argv array involves no shell at all.
 *
 * `--for-pack` (run by `prepack`, after the build) compiles nothing: it
 * drops every JavaScript source map under `dist/convex` and the comment that
 * links each one. They map tsc's readable output back to the same code in
 * TypeScript, so a stack trace reads as well without them, and they were
 * about 2.4 MB of the tarball. Local builds keep them, because test coverage
 * reads through them to `src/convex`. The doc comments go from the JavaScript
 * too: the declarations beside it carry them, where an editor reads them. It
 * also writes the messages under
 * `dist/runtime/locales` without indentation, which only the app's bundler reads.
 *
 * Usage:
 *   node scripts/build-convex-component.mjs
 *   node scripts/build-convex-component.mjs --for-pack
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const rootDir = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)

// The project's own TypeScript, run under the current Node — no `tsc` shim
// lookup on PATH, so it behaves the same under `pnpm run`, a git hook and CI.
const tsc = require.resolve('typescript/bin/tsc')
const project = resolve(rootDir, 'tsconfig.convex-component.build.json')

/** `source` without its doc comments, found by the parser so that a string or a pattern that looks like one stays. */
function withoutDocComments(source) {
  const file = ts.createSourceFile('file.js', source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  const comments = new Map()
  const visit = (node) => {
    for (const { pos, end } of ts.getLeadingCommentRanges(source, node.getFullStart()) ?? []) if (source.startsWith('/**', pos)) comments.set(pos, end)
    ts.forEachChild(node, visit)
  }
  visit(file)
  let out = ''
  let at = 0
  for (const [pos, end] of [...comments].sort(([a], [b]) => a - b)) {
    out += source.slice(at, pos)
    at = end + (/^\s*\n[ \t]*/.exec(source.slice(end))?.[0].length ?? 0)
  }
  return out + source.slice(at)
}

if (process.argv.includes('--for-pack')) {
  const convex = join(rootDir, 'dist', 'convex')
  for (const name of readdirSync(convex, { recursive: true, encoding: 'utf8' })) {
    const file = join(convex, name)
    if (name.endsWith('.map')) rmSync(file)
    else if (name.endsWith('.js')) writeFileSync(file, withoutDocComments(readFileSync(file, 'utf8').replace(/\n\/\/# sourceMappingURL=\S+\s*$/, '\n')))
  }
  const locales = join(rootDir, 'dist', 'runtime', 'locales')
  for (const name of readdirSync(locales)) writeFileSync(join(locales, name), JSON.stringify(JSON.parse(readFileSync(join(locales, name), 'utf8'))))
  process.exit(0)
}

try {
  execFileSync(process.execPath, [tsc, '--project', project], { cwd: rootDir, stdio: 'inherit' })
}
catch (error) {
  // tsc already printed its diagnostics; exit with its status, without a
  // second stack trace on top.
  process.exit(typeof error.status === 'number' ? error.status : 1)
}

const websiteConvexConfig = resolve(rootDir, 'website', 'backend', 'convex.config.ts')
if (existsSync(websiteConvexConfig)) {
  const now = new Date()
  utimesSync(websiteConvexConfig, now, now)
}
