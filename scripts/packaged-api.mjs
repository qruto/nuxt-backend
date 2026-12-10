#!/usr/bin/env node
/**
 * The packaged functions, generated from the instance `defineBackend`
 * builds with every domain on:
 *
 * - `src/convex/api.ts`, what `nuxt-backend/api` exports: every packaged
 *   function under its one name. An app's `backend/backend.ts` re-exports
 *   the module whole, which deploys each as `backend:<name>`.
 * - `src/convex/api.manifest.json`, the package's own list of them: name,
 *   domain, kind, visibility, and a hash of the argument and the return
 *   validators. An app's `api.lock.json` is checked against it.
 *
 * A function a domain builds inside its factory is exported as a forwarder
 * (src/convex/core/forward.ts). A domain whose functions are module-level
 * definitions is listed in STATIC_MODULES below and re-exported as it is:
 * that is how a domain leaves the forwarders, one at a time.
 *
 * Building the instance reaches no deployment and reads no env: it makes
 * closures and registered functions only. A name two domains share throws.
 *
 *   pnpm api:generate            write both files (part of `pnpm generate`)
 *   pnpm api:generate --check    fail when either is stale
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CONVEX = join(ROOT, 'src/convex')
/** The generated module, from the repository root. */
export const API_FILE = 'src/convex/api.ts'
/** The generated manifest, from the repository root. */
export const MANIFEST_FILE = 'src/convex/api.manifest.json'

/**
 * The modules whose exports are packaged functions as they stand, each with
 * its domain: `{ domain: 'flags', module: './flags/functions.js' }`. The
 * path is the one `src/convex/api.ts` imports. Empty while every domain
 * builds its functions in a factory.
 *
 * @type {ReadonlyArray<{ domain: string, module: string }>}
 */
export const STATIC_MODULES = []

/** A value with every object's keys sorted, so two spellings of one validator hash the same. */
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]))
  return value
}

/** The hash of a validator, from the JSON `exportArgs()` or `exportReturns()` gives: 16 hex characters. */
export function validatorHash(json) {
  return createHash('sha256').update(JSON.stringify(sorted(JSON.parse(json)))).digest('hex').slice(0, 16)
}

/** Whether a value is a registered Convex function. */
function isRegistered(value) {
  return typeof value === 'function' && typeof value.exportArgs === 'function'
}

/** One function's manifest row. `module` is set for one a static module exports. */
export function functionRow(name, domain, fn, module) {
  const kind = fn.isQuery ? 'query' : fn.isMutation ? 'mutation' : fn.isAction ? 'action' : undefined
  if (!kind) throw new Error(`[packaged-api] ${domain}'s ${name} is no query, mutation or action.`)
  const returns = fn.exportReturns()
  return {
    name,
    domain,
    kind,
    visibility: fn.isPublic ? 'public' : 'internal',
    args: validatorHash(fn.exportArgs()),
    // `null` is what a function without a `returns` validator exports.
    returns: returns === 'null' ? null : validatorHash(returns),
    ...(module ? { module } : {}),
  }
}

/**
 * Every packaged function, by name: the ones the instance forwards to, then
 * the static modules' exports. A name met twice is an error.
 *
 * @param {ReadonlyMap<string, { domain: string, fn: object }>} forwarded
 * @param {ReadonlyArray<{ domain: string, module: string, exports: Record<string, unknown> }>} [modules]
 */
export function functionRows(forwarded, modules = []) {
  const rows = new Map()
  const add = (row) => {
    const taken = rows.get(row.name)
    if (taken) throw new Error(`[packaged-api] two packaged functions are named ${row.name}: ${taken.domain}'s and ${row.domain}'s.`)
    rows.set(row.name, row)
  }
  for (const [name, { domain, fn }] of forwarded) add(functionRow(name, domain, fn))
  for (const { domain, module, exports } of modules) {
    for (const [name, fn] of Object.entries(exports)) {
      if (isRegistered(fn)) add(functionRow(name, domain, fn, module))
    }
  }
  return [...rows.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** The text of `src/convex/api.ts`. */
export function apiText(rows) {
  const forwardedRows = rows.filter(row => !row.module)
  const modules = Map.groupBy(rows.filter(row => row.module), row => row.module)
  const reExports = [...modules].sort(([a], [b]) => (a < b ? -1 : 1)).map(([module, list]) => `export { ${list.map(row => row.name).join(', ')} } from '${module}'`)
  const forwarders = forwardedRows.flatMap(row => [
    `/** \`backend:${row.name}\`: ${row.visibility === 'public' ? 'a public' : 'an internal'} ${row.kind} of ${row.domain}. */`,
    `export const ${row.name}: PackagedApi['${row.name}'] = /* @__PURE__ */ forward('${row.domain}', '${row.name}', '${row.kind}', '${row.visibility}')`,
  ])
  return `${[
    '// Generated by scripts/packaged-api.mjs from the instance defineBackend builds.',
    '// Do not edit: change the function in its domain, then run `pnpm generate`.',
    '//',
    '// Every packaged function under its one name. `export * from \'nuxt-backend/api\'`',
    '// in an app\'s backend/backend.ts deploys each as backend:<name>.',
    ...(forwardedRows.length > 0 ? ['import { forward } from \'./core/forward.js\'', 'import type { PackagedApi } from \'./server.js\''] : []),
    ...(reExports.length > 0 ? ['', ...reExports] : []),
    ...(forwarders.length > 0 ? ['', ...forwarders] : []),
  ].join('\n')}\n`
}

/** The text of `src/convex/api.manifest.json`. */
export function manifestText(rows) {
  return `${JSON.stringify({ functions: rows.map(({ name, domain, kind, visibility, args, returns }) => ({ name, domain, kind, visibility, args, returns })) }, null, 2)}\n`
}

/** The rows of the package as it stands: builds the instance from the sources. */
export async function readFunctionRows() {
  const load = file => import(pathToFileURL(join(CONVEX, file)).href)
  const { defineBackend } = await load('server.ts')
  const { useBackend } = await load('core/registry.ts')
  defineBackend({ billing: {}, ai: {}, referrals: {} })
  const modules = []
  for (const { domain, module } of STATIC_MODULES) modules.push({ domain, module, exports: await load(module.replace(/\.js$/, '.ts')) })
  return functionRows(useBackend('scripts/packaged-api.mjs').forwarded, modules)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rows = await readFunctionRows()
  const files = [[API_FILE, apiText(rows)], [MANIFEST_FILE, manifestText(rows)]]
  const read = (file) => {
    try {
      return readFileSync(join(ROOT, file), 'utf8')
    }
    catch {
      return ''
    }
  }
  if (process.argv.includes('--check')) {
    const stale = files.filter(([file, text]) => read(file) !== text).map(([file]) => file)
    if (stale.length > 0) {
      console.error(`${stale.join(' and ')} ${stale.length > 1 ? 'are' : 'is'} stale: run \`pnpm generate\`.`)
      process.exit(1)
    }
    console.log('packaged-api: up to date')
  }
  else {
    for (const [file, text] of files) writeFileSync(join(ROOT, file), text)
    const count = visibility => rows.filter(row => row.visibility === visibility).length
    console.log(`packaged-api: ${rows.length} functions (${count('public')} public, ${count('internal')} internal)`)
  }
}
