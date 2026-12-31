/**
 * Each landing's "What you get" (`::what-you-get{area="billing"}`):
 * the pages, components, composables, Nitro auto-imports, routes, setup
 * helpers, env names and findings that carry the area's tag
 * (areas.mjs), each linked to its own reference entry. Written as
 * website/shared/what-you-get.json, which the component and the agent
 * Markdown both read.
 */
import { BACKEND_ENV } from '../../src/convex/core/env-registry.ts'
import { FINDINGS } from '../../src/diagnostics/findings/index.ts'
import { BACKEND_PAGE_DEFS } from '../../src/pages/registry.ts'
import { setupHelpers } from './backend.mjs'
import { COMPONENT_AREAS, COMPOSABLE_AREAS, deadTags, envArea, HELPER_AREAS, PAGE_AREAS, ROUTE_AREAS, SERVER_AREAS, FINDING_GROUP_AREAS, tagOf } from './areas.mjs'
import { findingIds } from './cli.mjs'
import { familyPageOf } from './components.mjs'
import { PAGES } from './paths.mjs'
import { allComposables, apiPageOf, AREAS, composableApi, pathSlug, registered } from './registry.mjs'

/** Each kind as a landing lists it, and the page that lists all of them. */
const KINDS = {
  'Pages': `${PAGES.httpRoutes}#in-the-nuxt-app`,
  'Components': PAGES.components,
  'Composables': PAGES.composables,
  'Nitro auto-imports': '/docs/reference/nuxt#server-utilities',
  'Routes': PAGES.httpRoutes,
  'Backend helpers': PAGES.setupHelpers,
  'Environment variables': `${PAGES.envVars}#the-registry`,
  'Findings': PAGES.diagnostics,
}

/** Fails on a tag map key the code no longer has: a dead tag. */
function assertLive(map, names, what) {
  const dead = deadTags(map, names)
  if (dead.length) throw new Error(`areas.mjs tags ${what} the code does not have: ${dead.join(', ')}`)
}

/** Every item the package ships, with its kind, its tags and its own reference entry. */
function items() {
  const { components, server } = registered()
  const composables = allComposables()
  const helpers = setupHelpers()
  assertLive(COMPOSABLE_AREAS, composables.map(item => item.name), 'composables')
  assertLive(COMPONENT_AREAS, components.map(item => item.name), 'components')
  assertLive(PAGE_AREAS, BACKEND_PAGE_DEFS.map(def => def.key), 'pages')
  assertLive(HELPER_AREAS, helpers.map(item => item.name), 'backend helpers')
  assertLive(SERVER_AREAS, server, 'Nitro auto-imports')
  return [
    ...BACKEND_PAGE_DEFS.map(def => ({ kind: 'Pages', name: def.defaultPath, to: KINDS.Pages, tabs: [tagOf(PAGE_AREAS, def.key, 'the page'), 'ui'] })),
    ...components.map(({ name }) => ({ kind: 'Components', name: `<${name}>`, to: `${PAGES.components}/${familyPageOf(name)}#${name.toLowerCase()}`, tabs: [tagOf(COMPONENT_AREAS, name, 'the component'), 'ui'] })),
    ...composables.map(({ name }) => ({ kind: 'Composables', name, to: composableApi(name) ?? `${PAGES.composables}#at-a-glance`, tabs: [tagOf(COMPOSABLE_AREAS, name, 'the composable')] })),
    ...server.map(name => ({ kind: 'Nitro auto-imports', name, to: KINDS['Nitro auto-imports'], tabs: [tagOf(SERVER_AREAS, name, 'the Nitro auto-import')] })),
    ...Object.entries(ROUTE_AREAS).map(([route, tab]) => ({ kind: 'Routes', name: route, to: PAGES.httpRoutes, tabs: [tab] })),
    ...helpers.map(({ name, path }) => ({ kind: 'Backend helpers', name, to: apiPageOf(pathSlug(path)) ?? PAGES.setupHelpers, tabs: [tagOf(HELPER_AREAS, name, 'the helper')] })),
    ...Object.keys(BACKEND_ENV).map(name => ({ kind: 'Environment variables', name, to: KINDS['Environment variables'], tabs: [envArea(name)] })),
    ...findingIds().map(id => ({ kind: 'Findings', name: id, to: `${PAGES.diagnostics}#${id}`, tabs: [FINDING_GROUP_AREAS[FINDINGS[id].group]] })),
  ]
}

/** What each tab gets, by kind; and for the Reference tab, how many of each kind there are in all. */
export function whatYouGet() {
  const all = items()
  const kinds = Object.keys(KINDS)
  for (const kind of kinds) {
    if (!all.some(item => item.kind === kind)) throw new Error(`what-you-get: read no ${kind.toLowerCase()} from the code; a reader in scripts/docs-lookups/ lost its source`)
  }
  const byTab = Object.fromEntries(Object.keys(AREAS).map(tab => [tab, kinds
    .map(kind => ({ kind, items: all.filter(item => item.kind === kind && item.tabs.includes(tab)).map(({ name, to }) => ({ name, to })) }))
    .filter(group => group.items.length > 0)]))
  const reference = kinds.map((kind) => {
    const count = all.filter(item => item.kind === kind).length
    return { kind, items: [{ name: `${count} in all`, to: KINDS[kind], label: `${count} in all: ${kind.toLowerCase()}` }] }
  })
  return `${JSON.stringify({ ...byTab, reference }, null, 2)}\n`
}
