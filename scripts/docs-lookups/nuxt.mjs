/**
 * The package surface an app imports or gets auto-imported: the exports map
 * (package.json, with each entry's value exports read from its source), the
 * composables the module registers (src/nuxt/registry/), the headless ones it
 * exports (src/runtime/headless.ts) and the ones the base module passes through.
 */
import { baseModuleSurface, bindingsOf, entrypoints, typeMembers } from '../lib/surface.mjs'
import { COMPOSABLE_AREAS, tagOf } from './areas.mjs'
import { code, codes, link, table } from './markdown.mjs'
import { PAGES } from './paths.mjs'
import { allComposables, apiPageOf, areaTitle, composableApi, headlessComposables, pathSlug, registeredComposables, summaryOf, tierOf } from './registry.mjs'
import { valueExports } from './source.mjs'

// --- Entrypoints -------------------------------------------------------------

/**
 * What each subpath is for, in one line. A subpath added to the exports map
 * needs its line here: the lookup throws without one.
 */
export const USE_FOR = {
  '.': 'The Nuxt module: `modules: [\'nuxt-backend\']`, configured under the `backend` key',
  './server': '`defineBackend`, the whole backend from one call in `backend/backend.ts`. Also the error catalog, `verifyHuman`, error reports and check-ins, limits and their time units, and the types of the domain objects `backend` holds',
  './api': 'Every packaged function under its one name: `export * from \'nuxt-backend/api\'` in `backend/backend.ts` deploys each as `backend:<name>`',
  './http': 'The default export is the router of an app that `defineBackend` wires. It serves the auth routes, both webhooks, the one-click unsubscribe, `/ai/stream`, the health route and the signed file URLs. The `routes` key of `defineBackend` sets their paths',
  './auth': 'The names of sign-in, the account and the admin console: the options of the `auth`, `account` and `admin` keys, and the sensitive-action table',
  './app': 'For the managed `convex.config.ts`. `env` is the typed deployment env contract it passes to `defineApp`. `forwardEnv` passes the component its own env, and `stage` says which environment the deployment is',
  './billing': 'The names of billing: the options of the `billing` and `referrals` keys, `defineCatalog` and the catalog\'s types, and what plans, credits, orders, gifts and referrals read as',
  './email': 'The names of email and notifications: the options of the `email` and `notifications` keys, the data of every template the package sends, and the helpers a template of yours builds with',
  './ai': 'The names of AI: the options of the `ai` key, `backend.ai.defineQueue`, the moderation providers and the reports. They cover metered actions and persisted streams, reserved and settled in credits',
  './data': 'The names of files, search, workflows and presence: the options of the `storage` and `presence` keys, and `search` for a query of your own',
  './access': 'The names of launch access and feature flags: the options of the `access` and `flags` keys, what phases, invitations and the waitlist read as, and an administrator\'s flags',
  './events': 'The event registry: the options of the `events` key, what the audit log and the funnel read as, `defineActivation`, and `vBackendEvent` for a function of yours a hook hands an event to',
  './convex.config': 'The all-in-one `backend` component, which `convex.config.ts` mounts',
  './_generated/component': 'The `ComponentApi` type of the `backend` component (types only)',
  './auth.config': '`defineAuthConfig`: the default export of `auth.config.ts`, from the generated `config`',
  './test': '`backendTest`, `asUser`, `seedWorkspace`, `upload`, `drain`, `seedBilling`, `seedCredits`, `stubBilling`, `stubStorage` and `fixtures` for `convex-test`',
  './test-utils': '`mockBackend` and `backendVitest`: a fake backend under the composables in component and page tests',
  './eslint': '`backendEslint`: the platform\'s lint rules for the functions directory',
}

/** Where code that imports a subpath runs. */
function runsIn(source, typesOnly) {
  if (typesOnly) return 'types only'
  if (source === 'src/module.ts') return '`nuxt.config` (build time)'
  if (source === 'src/eslint.ts') return '`eslint.config` (lint time)'
  if (source === 'src/convex/test.ts') return 'Vitest (`convex-test`)'
  if (source.startsWith('src/runtime/test-utils/')) return 'Vitest (`nuxt` environment)'
  if (source.startsWith('src/runtime/server/')) return 'Nitro (`server/`)'
  return 'Convex functions (`backend/`)'
}

/** One entry of the exports map, read from the code. */
function entryOf({ subpath, path, source, typesOnly }) {
  const useFor = USE_FOR[subpath]
  if (!useFor) throw new Error(`the exports map's ${subpath} has no line in USE_FOR (scripts/docs-lookups/nuxt.mjs)`)
  return { subpath, path, source, useFor, runs: runsIn(source, typesOnly), values: typesOnly ? [] : valueExports(source), api: apiPageOf(pathSlug(path)) }
}

/** The exports map, one row per subpath. */
export function entrypointsTable() {
  return table(['Import', 'Runs in', 'Tier', 'Exports', 'For'], entrypoints().map(entryOf).map(entry => [
    entry.api ? link(code(entry.path), entry.api) : code(entry.path),
    entry.runs,
    tierOf(entry.path),
    entry.subpath === './api' ? `every packaged function, ${entry.values.length} in all` : codes(entry.values),
    entry.useFor,
  ]))
}

// --- Composables -------------------------------------------------------------

/** What the base module's aliases are, which carry no doc comment of their own. */
const ALIAS_SUMMARY = {
  useConnectionState: 'The live connection to the deployment, under a neutral name for the base module\'s.',
  useBackendClient: 'The imperative client, under a neutral name for the base module\'s.',
}

/**
 * One registered composable or helper as the composables table states it:
 * its tab, tier, summary and signature. The docs MCP's
 * `get-composable` answers with the same record (docs-mcp.mjs).
 */
export function composableFacts({ name, file }) {
  const api = composableApi(name)
  return {
    tab: areaTitle(tagOf(COMPOSABLE_AREAS, name, 'the composable')),
    tier: tierOf(name),
    summary: ALIAS_SUMMARY[name] ?? summaryOf(file, name),
    ...(headlessComposables().some(item => item.name === name) ? { import: '#backend/headless' } : {}),
    ...(api ? { api } : {}),
  }
}

/** One row per composable or helper of a list: its name, linked to its signature when the page has one, its tab, tier and summary. */
function factsTable(composables) {
  return table(['Name', 'Tab', 'Tier', 'What it is'], composables.map((composable) => {
    const facts = composableFacts(composable)
    const name = code(composable.name)
    return [facts.api ? link(name, facts.api.slice(PAGES.composables.length)) : name, facts.tab, facts.tier, facts.summary]
  }))
}

/** The auto-imported composables and helpers. */
export const composablesTable = () => factsTable(registeredComposables())

/** The components' own composables, from `#backend/headless`. */
export const headlessTable = () => factsTable(headlessComposables())

/** The base module's composables an app gets from it, listed apart: a name this package registers is its own. */
export function baseComposablesList() {
  const own = new Set(registeredComposables().map(({ name }) => name))
  return `${codes(baseModuleSurface().composables.filter(name => !own.has(name)))}.`
}

/** The member names of a composable's `Use<Name>Return` type, what it extends included, when its file names one. */
function returnShape(name, file) {
  return typeMembers(file, `${name[0].toUpperCase()}${name.slice(1)}Return`)
}

/** The fields Composable conventions names, which a composable returns when it reads or acts. */
const CONVENTION_FIELDS = ['isLoading', 'isReady', 'isPending', 'error']

/** One row per composable whose `Use<Name>Return` has any of the convention's fields: which ones it returns. */
export function conventionsTable() {
  const rows = allComposables().flatMap(({ name, file }) => {
    const shape = returnShape(name, file)
    return shape?.some(field => CONVENTION_FIELDS.includes(field)) ? [[code(name), ...CONVENTION_FIELDS.map(field => shape.includes(field) ? 'yes' : '')]] : []
  })
  return table(['Composable', ...CONVENTION_FIELDS.map(code)], rows)
}

/**
 * One row per composable that returns `bind`: its bindings, by how a
 * template spreads them. An element is spread as it is, and a function of
 * an item with the item. A binding is never a ref (`defineBindings`): a
 * template unwraps only a top-level one, so a ref in `bind` would need
 * `.value`, and the table refuses it.
 */
export function bindingsTable() {
  const rows = allComposables().flatMap(({ name, file }) => {
    const kinds = bindingsOf(file, `${name[0].toUpperCase()}${name.slice(1)}Return`)
    if (!kinds) return []
    if (kinds.ref.length) throw new Error(`${name}().bind holds refs (${kinds.ref.join(', ')}): build it with defineBindings, so each is spread as it is`)
    const names = (members, shape) => members.length ? codes(members.map(member => shape(member))) : ''
    return [[code(name), names(kinds.object, member => `bind.${member}`), names(kinds.function, member => `bind.${member}(…)`)]]
  })
  return table(['Composable', 'Elements: spread as they are', 'Functions of an item: spread what they return'], rows)
}
