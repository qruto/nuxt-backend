#!/usr/bin/env node
/**
 * The packaged functions, generated from the instance `defineBackend`
 * builds with every domain on:
 *
 * - `src/convex/api.ts`, what `nuxt-backend/api` exports: every packaged
 *   function under its one name. An app's `backend/backend.ts` re-exports
 *   the module whole, which deploys each as `backend:<name>`.
 * - `src/convex/api.manifest.json`, the package's own list of them: name,
 *   domain, kind, visibility, a hash of the argument and the return
 *   validators, and the key of `defineBackend` a function needs when it is
 *   not in every app. An app's `api.lock.json` is checked against it.
 *
 * "Every domain on" means every key that turns functions on (GATES below):
 * a function an option builds is exported like any other, and refuses
 * `unconfigured` in an app that leaves the option out. Each gate is also
 * built on its own, which is how a function is given the key it needs.
 *
 * A function a domain builds inside its factory is exported as a forwarder
 * (src/convex/core/forward.ts). A domain whose functions are module-level
 * definitions is listed in STATIC_MODULES below and re-exported as it is:
 * that is how a domain leaves the forwarders, one at a time.
 *
 * Building the instance reaches no deployment: it makes closures and
 * registered functions only. It does read env: billing, built here like
 * every optional domain, picks its provider from the deployment's variables
 * (BUILD_ENV below), so the generator clears those for its own builds and
 * what it writes never depends on the shell it runs in. A name two domains
 * share throws, and so does a member it cannot classify.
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

/**
 * The keys of `defineBackend` that turn functions on, each with options
 * that set it and what it cannot be built without: an optional domain, or an
 * option of a domain every app has. In this order: a function belongs to the
 * first gate it appears under, so `billing` comes before what needs it.
 *
 * A function that exists only under a key missing here is caught twice: the
 * instance refuses a function `nuxt-backend/api` does not export, and the
 * type test holds the generated names to `PackagedApi`.
 *
 * @type {ReadonlyArray<{ needs: string, options: Record<string, unknown> }>}
 */
export const GATES = [
  { needs: 'billing', options: { billing: {} } },
  { needs: 'ai', options: { billing: {}, ai: {} } },
  { needs: 'referrals', options: { billing: {}, referrals: {} } },
  { needs: 'presence', options: { presence: {} } },
  { needs: 'apiKeys', options: { permissions: { 'things:read': 'Read things' }, apiKeys: {} } },
  { needs: 'agents', options: { agents: {} } },
  { needs: 'webhooks', options: { webhooks: { events: { 'thing.made': 'A thing was made' } } } },
  { needs: 'admin.reports', options: { admin: { reports: { describe: async () => null, hide: async () => {} } } } },
  { needs: 'access.memberTickets', options: { access: { memberTickets: {} } } },
  { needs: 'email.contact', options: { email: { contact: {} } } },
]

/** The variables building the instance reads, cleared for the generator's own builds. */
const BUILD_ENV = /^(?:BILLING_|POLAR_|BACKEND_ENVIRONMENT$|SITE_URL$)/

/** Whether a value is a registered Convex function. */
function isRegistered(value) {
  return typeof value === 'function' && typeof value.exportArgs === 'function'
}

/** The one of `flags` a function carries, or an error that names it: none or two is a function Convex would not deploy as meant. */
function oneOf(fn, flags, what, subject) {
  const set = Object.entries(flags).filter(([flag]) => fn[flag] === true).map(([, value]) => value)
  if (set.length !== 1) throw new Error(`[packaged-api] ${subject} cannot be classified: it is ${set.length === 0 ? 'no' : 'more than one'} ${what}.`)
  return set[0]
}

/** Where the package's builder keeps a function's policy (src/convex/core/packaged.ts). */
const POLICY = Symbol.for('nuxt-backend.policy')
/** Where it keeps the limit a function spends: `'write'`, or `null`. */
const SPENDS = Symbol.for('nuxt-backend.spends')

/** A policy as the manifest lists it: its keys sorted, so a row changes only when the policy does; `null` for a function no policy was given yet. */
function policyRow(policy) {
  if (!policy) return null
  return Object.fromEntries(Object.entries(policy).sort(([a], [b]) => a.localeCompare(b)))
}

/**
 * One function's manifest row. `module` is set for one a static module
 * exports, `needs` for one that is not in every app.
 */
export function functionRow(name, domain, fn, { module, needs } = {}) {
  const subject = `${domain}'s ${name}`
  if (!isRegistered(fn)) throw new Error(`[packaged-api] ${subject} cannot be classified: it is no Convex function.`)
  const kind = oneOf(fn, { isQuery: 'query', isMutation: 'mutation', isAction: 'action' }, 'query, mutation or action', subject)
  const visibility = oneOf(fn, { isPublic: 'public', isInternal: 'internal' }, 'public or internal function', subject)
  const takes = fn.exportArgs()
  const returns = fn.exportReturns()
  return {
    name,
    domain,
    kind,
    visibility,
    args: validatorHash(takes),
    // `null` is what a function without a `returns` validator exports.
    returns: returns === 'null' ? null : validatorHash(returns),
    policy: policyRow(fn[POLICY]),
    // The manifest leaves the rest out (manifestText): what it spends, for the tests,
    // and its validators as Convex exports them, for the agents' reference.
    spends: fn[SPENDS] ?? null,
    takes,
    answers: returns,
    ...(needs ? { needs } : {}),
    ...(module ? { module } : {}),
  }
}

/**
 * Every packaged function, by name: the ones the instance forwards to, then
 * the static modules' exports. A name met twice is an error, and so is an
 * export of a static module that is no function: a module listed there
 * holds only what is deployed.
 *
 * @param {ReadonlyMap<string, { domain: string, fn: object }>} forwarded
 * @param {ReadonlyArray<{ domain: string, module: string, exports: Record<string, unknown> }>} [modules]
 * @param {ReadonlyMap<string, string>} [needs] The key each function that is not in every app needs, by name.
 */
export function functionRows(forwarded, modules = [], needs = new Map()) {
  const rows = new Map()
  const add = (row) => {
    const taken = rows.get(row.name)
    if (taken) throw new Error(`[packaged-api] two packaged functions are named ${row.name}: ${taken.domain}'s and ${row.domain}'s.`)
    rows.set(row.name, row)
  }
  for (const [name, { domain, fn }] of forwarded) add(functionRow(name, domain, fn, { needs: needs.get(name) }))
  for (const { domain, module, exports } of modules) {
    for (const [name, fn] of Object.entries(exports)) add(functionRow(name, domain, fn, { module, needs: needs.get(name) }))
  }
  return [...rows.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** The text of `src/convex/api.ts`. */
export function apiText(rows) {
  const forwardedRows = rows.filter(row => !row.module)
  const modules = Map.groupBy(rows.filter(row => row.module), row => row.module)
  const reExports = [...modules].sort(([a], [b]) => (a < b ? -1 : 1)).map(([module, list]) => `export { ${list.map(row => row.name).join(', ')} } from '${module}'`)
  const forwarders = forwardedRows.flatMap(row => [
    `/** \`backend:${row.name}\`: ${row.visibility === 'public' ? 'a public' : 'an internal'} ${row.kind} of ${row.domain}${row.needs ? `, with the \`${row.needs}\` key` : ''}. */`,
    `export const ${row.name}: PackagedApi['${row.name}'] = /* @__PURE__ */ forward('${row.domain}', '${row.name}', '${row.kind}', '${row.visibility}'${row.needs ? `, '${row.needs}'` : ''})`,
  ])
  return `${[
    '// Generated by scripts/packaged-api.mjs from the instance defineBackend builds.',
    '// Do not edit: change the function in its domain, then run `pnpm generate`.',
    '//',
    '// Every packaged function under its one name. `export * from \'nuxt-backend/api\'`',
    '// in an app\'s backend/backend.ts deploys each as backend:<name>.',
    ...(forwardedRows.length > 0 ? ['import { forward } from \'./core/forward.js\'', 'import type { PackagedApi } from \'./core/packaged-api.js\''] : []),
    ...(reExports.length > 0 ? ['', ...reExports] : []),
    ...(forwarders.length > 0 ? ['', ...forwarders] : []),
  ].join('\n')}\n`
}

/** The text of `src/convex/api.manifest.json`. */
export function manifestText(rows) {
  return `${JSON.stringify({ functions: rows.map(({ name, domain, kind, visibility, args, returns, policy, needs }) => ({ name, domain, kind, visibility, args, returns, policy, ...(needs ? { needs } : {}) })) }, null, 2)}\n`
}

/** Two option objects as one, key by key: `{ admin: { reports } }` beside `{ billing: {} }`. */
function merged(a, b) {
  const out = { ...a }
  for (const [key, value] of Object.entries(b)) {
    const both = value && typeof value === 'object' && out[key] && typeof out[key] === 'object'
    out[key] = both ? merged(out[key], value) : value
  }
  return out
}

/**
 * The key each function needs, from what each set of options builds: none for
 * a function of the bare instance, the gate's for one its options add.
 * A function only several gates together build, or one that a gate removes,
 * has no key to name, and fails the run.
 *
 * @param built - The functions one set of options builds, by name.
 */
export function neededKeys(built) {
  const needs = new Map()
  const known = new Set(built({}).keys())
  for (const gate of GATES) {
    for (const name of [...built(gate.options).keys()].filter(name => !known.has(name))) {
      known.add(name)
      needs.set(name, gate.needs)
    }
  }
  // The validators are read off the instance with everything on: the one a configured app deploys.
  const whole = built(GATES.reduce((options, gate) => merged(options, gate.options), {}))
  const said = (names, one, many) => `[packaged-api] ${names.join(', ')} ${names.length === 1 ? one : many}`
  const combined = [...whole.keys()].filter(name => !known.has(name))
  if (combined.length > 0) throw new Error(said(combined, 'exists only with several keys of GATES set at once: give it a gate of its own.', 'exist only with several keys of GATES set at once: give them a gate of their own.'))
  const lost = [...known].filter(name => !whole.has(name))
  if (lost.length > 0) throw new Error(said(lost, 'is gone once every key of GATES is set: a function may not depend on a key being left out.', 'are gone once every key of GATES is set: a function may not depend on a key being left out.'))
  return { needs, whole }
}

/**
 * The rows of the package as it stands: builds the instance from the
 * sources, with no option, then under each gate, then with every gate on.
 */
export async function readFunctionRows() {
  const load = file => import(pathToFileURL(join(CONVEX, file)).href)
  const { defineBackend } = await load('server.ts')
  const { resetBackend, useBackend } = await load('core/registry.ts')
  const cleared = Object.entries(process.env).filter(([name]) => BUILD_ENV.test(name))
  for (const [name] of cleared) delete process.env[name]
  /** The functions one set of options builds. The generator writes the list an instance is held to, so it is exempt from it. */
  const built = (options) => {
    resetBackend({ unlisted: true })
    defineBackend(options)
    return useBackend('scripts/packaged-api.mjs').forwarded
  }
  try {
    const { needs, whole } = neededKeys(built)
    const modules = []
    for (const { domain, module } of STATIC_MODULES) modules.push({ domain, module, exports: await load(module.replace(/\.js$/, '.ts')) })
    return functionRows(whole, modules, needs)
  }
  finally {
    resetBackend()
    for (const [name, value] of cleared) process.env[name] = value
  }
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
