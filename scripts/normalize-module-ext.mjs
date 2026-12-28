#!/usr/bin/env node
/**
 * Post-processes the Nuxt module build in `dist/`, in four steps:
 *
 * 1. Renames the entry from `.mjs`/`.d.mts` to `.js`/`.d.ts`, and points
 *    `types.d.ts` at it. `@nuxt/module-builder` hardcodes `module.mjs`,
 *    `module.d.mts` and `types.d.mts`; the package is `"type": "module"`,
 *    so plain extensions are ESM too, and match the Convex component output
 *    (which `tsc` emits as `.js`/`.d.ts`).
 * 2. Drops `module.d.cts`, the CJS declaration stub the dev stub emits.
 * 3. Drops the `.d.ts` siblings of the MCP tool files, which Nitro would
 *    otherwise bundle.
 * 4. Repairs the doubled `.js.js` specifiers mkdist writes into runtime
 *    declarations. A real build only: in the stub `dist/runtime` is a link
 *    to `src/runtime`, so the step is skipped there.
 *
 * Idempotent and safe after both the production build (`nuxt-module-build
 * build`) and the dev stub (`nuxt-module-build build --stub`): each step acts
 * only on the files it finds, and the last one never writes through the
 * stub's link into the sources.
 *
 * Usage:
 *   node scripts/normalize-module-ext.mjs
 */

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const dist = resolve(__dirname, '..', 'dist')

const rename = (from, to) => {
  const src = join(dist, from)
  if (existsSync(src)) renameSync(src, join(dist, to))
}

// ESM entry + its declaration map: pure renames (no self-referencing imports).
rename('module.mjs', 'module.js')
rename('module.d.mts', 'module.d.ts')

// Aggregated types re-export from `./module.mjs`; rewrite the specifier first.
const typesSrc = join(dist, 'types.d.mts')
if (existsSync(typesSrc)) {
  const out = readFileSync(typesSrc, 'utf8').replaceAll('./module.mjs', './module.js')
  writeFileSync(join(dist, 'types.d.ts'), out)
  rmSync(typesSrc)
}

// Drop the unreferenced CJS declaration stub emitted only in dev/stub mode.
const cts = join(dist, 'module.d.cts')
if (existsSync(cts)) rmSync(cts)

// Drop `.d.ts` siblings from the MCP tools directory. The tool files are
// registered with @nuxtjs/mcp-toolkit's definition scan and imported by its
// generated server template; with a declaration sibling next to each tool's
// `.js`, Nitro's rollup resolution picks the `.d.ts` up into the server
// bundle and dies parsing `declare const` ("Expected ';', '}' or <eof>").
// Nothing imports these types by subpath — the only export is `./mcp` →
// `dist/runtime/server/mcp/index.js`, whose declarations stay intact.
const toolsDir = join(dist, 'runtime', 'server', 'mcp', 'tools')
if (existsSync(toolsDir)) {
  const { readdirSync } = await import('node:fs')
  for (const file of readdirSync(toolsDir)) {
    if (file.endsWith('.d.ts')) rmSync(join(toolsDir, file))
  }
}

// mkdist's declarations append `.js` to a specifier that already ends in it:
// a runtime file importing `../../../convex/core/errors.js` (outside the runtime
// tree, so written with its extension) declares `errors.js.js`, which
// resolves to nothing, and the types that cross it read as `any`. Only in a
// real build: in the stub, dist/runtime is a link to src/runtime.
const runtimeDir = join(dist, 'runtime')
if (existsSync(runtimeDir)) {
  const { lstatSync, readdirSync } = await import('node:fs')
  if (!lstatSync(runtimeDir).isSymbolicLink()) {
    const declarations = readdirSync(runtimeDir, { recursive: true, encoding: 'utf8' }).filter(file => /\.d\.(?:vue\.)?ts$/.test(file))
    for (const file of declarations) {
      const path = join(runtimeDir, file)
      const text = readFileSync(path, 'utf8')
      const fixed = text.replace(/\.js\.js(['"])/g, '.js$1')
      if (fixed !== text) writeFileSync(path, fixed)
    }
  }
}
