/**
 * Reference › Capabilities: every capability of the registry (src/convex/core/capabilities/),
 * with its features, what it is built on, how it runs in development, and the
 * env names, findings, DevTools tab and playground pages it owns, then the
 * features that span them all (website/shared/docs-capabilities.ts).
 *
 * A feature is a docs page that names a `capability:` in its frontmatter: its
 * title, description and status are the row. Nobody lists a feature by hand.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PANEL_TABS } from '../../devtools-client-app/app/nav.ts'
import { FINDINGS } from '../../src/diagnostics/findings/index.ts'
import { CAPABILITY_STATE_MEANING, CAPABILITY_STATES, CAPABILITIES } from '../../src/convex/core/capabilities/index.ts'
import { journeyOrder } from '../../website/shared/agent-surfaces.ts'
import { DOCS_CAPABILITIES } from '../../website/shared/docs-capabilities.ts'
import { DOCS_SOURCES, REFERENCE_DIR } from '../../website/shared/docs-routes.ts'
import { docsFiles } from '../lib/docs-pages.mjs'
import { frontmatter } from '../lib/frontmatter.mjs'
import { blocks, code, link, list, table } from './markdown.mjs'
import { diagnosticsLink, PAGES } from './paths.mjs'
import { root } from './source.mjs'

/** The label of the DevTools tab a panel id names. */
const tabLabel = id => PANEL_TABS.find(tab => tab.id === id).label

/** What each `status` reads as in a feature's row. */
const STATUS_LABELS = { stable: 'Available', experimental: 'Experimental', deprecated: 'Deprecated' }

/** Every hand-written docs page, with its frontmatter, in the sidebar's order. */
function handWrittenPages() {
  const content = join(root, 'website/content')
  return docsFiles(content, DOCS_SOURCES)
    .filter(({ file }) => !file.startsWith(`${REFERENCE_DIR}/`))
    .sort((a, b) => journeyOrder(a.stem, b.stem))
    .map(({ file, route }) => ({ file, route, meta: frontmatter(readFileSync(join(content, file), 'utf8')) }))
}

/**
 * A description as a table cell renders it: frontmatter is plain text, but
 * the page is Markdown, where a bare `<AuthForm>` or `/d/<id>` would parse
 * as a tag. Each word holding an angle bracket becomes a code span.
 */
function cellText(description) {
  return description.split(/(\s+)/).map((word) => {
    if (!word.includes('<') || !word.includes('>') || word.includes('`')) return word
    const [, body, tail] = word.match(/^(.*?)([,.;:)]?)$/)
    return `\`${body}\`${tail}`
  }).join('')
}

/** The features of a section: a row per page that names it. */
function featuresTable(pages, id) {
  const rows = pages.filter(page => page.meta.capability === id)
  if (rows.length === 0) throw new Error(`capabilities: no docs page names capability "${id}"`)
  return table(['Feature', 'What it gives you', 'Status'], rows.map(({ meta, route }) => [link(meta.title, route), cellText(meta.description), STATUS_LABELS[meta.status || 'stable']]))
}

/** What a capability runs on and what belongs to it, each name linked to its entry. */
function capabilityFacts(name) {
  const capability = CAPABILITIES[name]
  const findings = Object.keys(FINDINGS).filter(id => FINDINGS[id].capability === name)
  return list([
    `**Built on:** ${capability.providers.map(provider => `${provider.name}, for ${provider.gives}`).join('; ')}.`,
    `**In development:** ${capability.development}.`,
    `**Env:** ${capability.env.length ? capability.env.map(env => link(code(env), `${PAGES.envVars}#the-registry`)).join(', ') : 'none of its own'}.`,
    `**Findings:** ${findings.length ? `${findings.map(diagnosticsLink).join(', ')}; \`doctor --only ${name}\` runs them` : 'none of its own'}.`,
    `**DevTools:** the ${tabLabel(capability.devtools)} tab.`,
    `**In the ${link('playground', '/docs/start/playground')}:** ${capability.playground.map(code).join(', ')}.`,
  ])
}

/** The page's generated region: a section per capability, then what spans them. */
export function capabilitiesPage() {
  const pages = handWrittenPages().filter(page => page.meta.capability)
  const known = new Set(DOCS_CAPABILITIES.map(({ id }) => id))
  const unknown = pages.filter(page => !known.has(page.meta.capability))
  if (unknown.length > 0) {
    throw new Error(`capabilities: ${unknown.map(page => `${page.file} names capability "${page.meta.capability}"`).join(', ')}: use one of ${[...known].join(', ')} (website/shared/docs-capabilities.ts)`)
  }
  return blocks(DOCS_CAPABILITIES.map(({ id, title, intro }) => blocks(
    `## ${title}`,
    intro,
    featuresTable(pages, id),
    CAPABILITIES[id] && capabilityFacts(id),
  )))
}

/** The four states of a capability, in the registry's words. */
export function capabilityStates() {
  return table(['State', 'Light', 'Means'], CAPABILITY_STATES.map(state => [code(state), CAPABILITY_STATE_MEANING[state].light, CAPABILITY_STATE_MEANING[state].means]))
}
