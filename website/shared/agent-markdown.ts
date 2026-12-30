import { CORE_SKILL, TASK_SKILLS } from '../../src/guidance/skills'
import { AGENT_PROVIDERS } from './agent-links'
import { AGENT_PROMPT } from './agent-prompt'
import { CORE_SKILL_URL, DOCS_FOR_AGENTS, skillsAddCommand, tabOf } from './agent-surfaces'
import { CONSOLE_RUNS, consoleCommand } from './console'
import { DOCS_MCP_PAGE, DOCS_MCP_URL } from './docs-mcp'
import { DOCS_VERSION } from './docs-version'
import { AGENT_FILES_COMMAND, HOME_AGENT_TOOLS, HOME_CALLS, HOME_CAPABILITIES, HOME_FEATURES, HOME_FILE_NOTES, HOME_FILES, HOME_FINDINGS, HOME_FUNCTIONS, HOME_GROUPS, HOME_MCP_TOOLS, HOME_PROVIDER_ROWS, HOME_PROVIDERS, HOME_WIRES, HOME_TALLY, inWordsCapitalized, isExperimental } from './home'
import { pageKeys, type PageKeyFields } from './page-keys'
import { PM_NOTE, PM_TAG } from './pm'
import { SITE } from './site'
import WHAT_YOU_GET from './what-you-get.json'

// THE PAGES AS AGENTS READ THEM. `/raw/<page>.md` and `/llms-full.txt` print
// each page from its parsed body, and a block whose Vue component draws what
// the reader sees has nothing in it to print: an agent got
// `<agent-prompt-links></agent-prompt-links>` and never the links. And the
// page header (its version, kind, status and keys) comes from the
// frontmatter and the chrome, which the twin leaves out.
//
// - modules/docs-pages.ts runs `expandForAgents` over every page as it is
//   parsed: each docs block gets the text it stands for as children, which
//   its component does not render as a slot, so the site itself does not
//   change.
// - server/plugins/agent-surfaces.ts runs `openTwin` over the copy of a
//   page nuxt-agent-discovery is about to print: the homepage's blocks get
//   their text there (in the stored page it would ride the homepage's
//   payload for nothing), every filled block gives up its wrapper tag, and
//   the page opens with its header. Only the copy: the site's search
//   indexes every word of the stored page, and would find text the page
//   never shows.

/** A minimark node: `[tag, props, ...children]`, or a text string. */
type MinimarkNode = string | [string, Record<string, unknown>, ...MinimarkNode[]]

type Props = Record<string, unknown>

type Fillers = Record<string, (props: Props) => MinimarkNode[]>

/** One kind of what a tab ships, as `::what-you-get` lists it. */
interface WhatYouGetGroup {
  kind: string
  items: Array<{ name: string, to: string, label?: string }>
}

const link = (href: string, text: MinimarkNode): MinimarkNode => ['a', { href }, text]
const code = (text: string): MinimarkNode => ['code', {}, text]
const item = (...children: MinimarkNode[]): MinimarkNode => ['li', {}, ...children]

/** The text each kind of docs block stands for, as minimark children. */
const BLOCK_FILLERS: Fillers = {
  'what-you-get': ({ area }) => [
    ['ul', {}, ...((WHAT_YOU_GET as Record<string, WhatYouGetGroup[]>)[String(area)] ?? []).map(({ kind, items }) =>
      item(`${kind}: `, ...items.flatMap(({ name, to, label }, i): MinimarkNode[] => [...(i ? [', '] : []), link(to, label ?? code(name))])))],
  ],
  'agent-prompt-links': () => [
    ['p', {}, 'Or open it in your agent with the prompt typed in:'],
    ['ul', {}, ...AGENT_PROVIDERS.map(({ agent, maker, links }) =>
      item(`${agent} (${maker}): `, ...links.flatMap(({ app, href }, i): MinimarkNode[] => [...(i ? [', '] : []), link(href, app)])))],
  ],
}

/** Names as prose lists them: `a`, `a or b`, `a, b or c`. */
const orList = (names: readonly string[]): string => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`

/** Names of code with commas between. */
const codeList = (names: readonly string[]): MinimarkNode[] => names.flatMap((name, i): MinimarkNode[] => [...(i ? [', '] : []), code(name)])

/**
 * What each block of the homepage (content/index.md) stands for. The
 * homepage is a console of Vue blocks with no prose of their own, so this
 * is what `/raw/index.md` and the head of `/llms-full.txt` say: what the
 * package is, the features it shows at work, its capabilities and who runs each, the file that wires them, the
 * billing providers, the doctor, the agent kit and the install. A block that
 * holds children of its own, as the wiring's code, keeps them after this.
 */
const HOME_FILLERS: Fillers = {
  'home-hero': () => [
    ['p', {}, SITE.lead],
    ['p', {}, `${HOME_TALLY}.`],
    ['p', {}, 'Start a new app from the starter with ', code(SITE.starter.npm), ', or add the package to an app you have with ', code(SITE.install), '. To hand the install to a coding agent, give it this prompt:'],
    ['pre', { language: 'text', code: AGENT_PROMPT }, code(AGENT_PROMPT)],
    ['ul', {},
      item(link('/docs/start/quickstart', 'Quickstart'), ': from an empty Nuxt app to a running backend.'),
      item(link('/docs/start', 'Start'), ': what the package is, and whether it fits.'),
      item(link('/playground', 'Playground'), ': Panels, the app the tutorial builds, running for a signed-in person; it has no Markdown twin.')],
  ],
  'home-console': () => [
    ['h2', {}, 'One command checks it all'],
    ['p', {}, code('npx nuxt-backend doctor'), ` checks your whole setup and names the next step. It reads the project, the deployment and the providers, can report ${HOME_FINDINGS.all} findings, and prints a fix under each. With `, code('--fix'), ' it makes the changes it can, and asks before each. With ', code('--prod'), ` it checks the production deployment, where ${HOME_FINDINGS.failProduction} findings hold a release in CI until they are cleared. `, code('--only <capability>'), ' checks one capability and ', code('--json'), ' prints the report for a script or an agent.'],
    ['ul', {}, ...CONSOLE_RUNS.map(run => item(code(consoleCommand(run)), `: ${run.lines.length} check${run.lines.length === 1 ? '' : 's'}, `, link(run.docs, `the ${run.label} docs`)))],
    ['p', {}, link('/docs/test/doctor', 'Diagnose your setup'), ' says how to read a finding, and ', link('/docs/reference/cli#doctor', 'the reference'), ' lists every check and its fix.'],
  ],
  'home-features': () => [
    ['h2', {}, 'Press a key, it already works'],
    ['ul', {}, ...HOME_FEATURES.map(feature => item(link(feature.docs, feature.title), `${isExperimental(feature.capability) ? ' (experimental)' : ''}: ${feature.body} `, code(HOME_CALLS[feature.capability])))],
  ],
  'home-capabilities': () => [
    ['h2', {}, `${inWordsCapitalized(HOME_CAPABILITIES.length)} services, one API`],
    ['p', {}, `${inWordsCapitalized(HOME_CAPABILITIES.length)} `, link('/docs/reference/capabilities', 'capabilities'), ', each a service a client app needs, and who runs it. Your code calls the package, and the package calls the provider:'],
    ...HOME_GROUPS.flatMap((group): MinimarkNode[] => [
      ['h3', {}, group],
      ['ul', {}, ...HOME_CAPABILITIES.filter(entry => entry.group === group).map(entry => item(link(entry.docs, entry.title), `${entry.status === 'available' ? '' : ` (${entry.status})`}: ${entry.gives}. Runs on ${orList(entry.by.map(provider => provider.name))}.`))],
    ]),
  ],
  'home-wiring': () => [
    ['h2', {}, 'One file wires it all'],
    ['p', {}, 'One line of ', code('backend/backend.ts'), ` deploys the package's ${HOME_FUNCTIONS} public functions, and pages call each as `, code('api.backend.<name>'), '. Billing and AI turn on when their key is added to ', code('defineBackend'), '. The files ', code('npx nuxt-backend init'), ' writes into ', code('backend/'), ', by who writes them after that:'],
    ['ul', {}, ...HOME_FILES.map(({ owner, files }) => item(`${owner}: `, ...codeList(files), `. ${HOME_FILE_NOTES[owner]}`))],
    ['p', {}, 'Its three lines of code:'],
    ['ul', {}, ...HOME_WIRES.map(wire => item(code(wire.line), `: ${wire.count} ${wire.unit}. ${wire.what} ${wire.parts.map(part => 'count' in part ? `${part.name}: ${part.count}` : `${part.name}: ${part.what}`).join('; ')}.`))],
    ['p', {}, link('/docs/reference/configuration/project-files', 'Project files'), ' says what each holds. This is ', code('backend.ts'), ', without its comments, as the starter has it:'],
  ],
  'home-providers': () => [
    ['h2', {}, 'Pick your billing provider'],
    ['p', {}, `${inWordsCapitalized(HOME_PROVIDERS.length)} billing providers, each a merchant of record: the seller in its own name, who collects and remits the sales tax. `, code('BILLING_PROVIDER'), ' picks one, and your code stays the same. What each adapter supports in code:'],
    ['ul', {}, ...HOME_PROVIDERS.map(({ id, name, standard }) => item(`${name} (${standard ? 'the default' : 'experimental'}): ${HOME_PROVIDER_ROWS.map(row => `${row.name.toLowerCase()}: ${row.cells.find(cell => cell.provider === id)!.text.toLowerCase().replace('pdf', 'PDF')}`).join('; ')}.`))],
    ['p', {}, link('/docs/build/billing/providers', 'The full matrix'), ' has every row, and marks each cell that has not run on the provider\'s sandbox yet.'],
  ],
  'home-agents': () => [
    ['h2', {}, 'Say what to build, and your coding agent builds it'],
    ['p', {}, 'The install prompt above teaches a coding agent the package. In an app that has it, ', code(AGENT_FILES_COMMAND), ' writes the skills, an ', code('AGENTS.md'), ' section and the MCP server.'],
    ['ul', {}, ...HOME_AGENT_TOOLS.map(tool => item(tool.title, ': ', tool.body, ' ', link(tool.docs, tool.key.label), '.'))],
    ['p', {}, 'The MCP server reads with ', ...codeList(HOME_MCP_TOOLS.reads), ', and writes with ', ...codeList(HOME_MCP_TOOLS.writes), '.'],
    ['p', {}, 'A coding agent that builds an app on the package reads its skills: the core, ', code(CORE_SKILL.name), ', with the rules, the CLI and the env, and a task skill for each part of the app:'],
    ['ul', {}, ...TASK_SKILLS.map(({ name, covers }) => item(link(`/.well-known/skills/${name}/SKILL.md`, code(name)), `: ${covers}`))],
    ['p', {}, 'Outside an app, install them with ', code(skillsAddCommand(SITE.url)), '. ', link('/docs/start/agents', 'Skills and agent files'), ' covers what each holds, and ', link(DOCS_FOR_AGENTS, 'Docs for agents'), ' lists everything this site serves to agents.'],
    ['p', {}, 'These docs answer as MCP tools too, read-only and with no sign-in: ', code(DOCS_MCP_URL), '. ', link(DOCS_MCP_PAGE, 'Docs MCP'), ' lists the tools and connects a client.'],
  ],
  'home-closing-cta': () => [
    ['h2', {}, SITE.closing.join(', ').replace(/, \w/g, start => start.toLowerCase()).replaceAll('\u2060', '')],
    ['p', {}, 'Add the module with ', code(SITE.install), '. The first ', code('npx nuxt-backend dev'), ' writes the backend\'s files and fills in the environment. Open the app and sign in with the code in the terminal.'],
  ],
}

/** Fill one node, then its children; a node that already has children is left as it is. */
function expand(node: MinimarkNode, fillers: Fillers): void {
  if (typeof node === 'string') return
  const [tag, props, ...children] = node
  if (children.length > 0) return children.forEach(child => expand(child, fillers))
  node.push(...(fillers[tag]?.(props) ?? []))
}

/** Fill one block of the homepage, its own children kept after the text. */
function fillHome(node: MinimarkNode): void {
  if (typeof node === 'string') return
  node.splice(2, 0, ...(HOME_FILLERS[node[0]]?.(node[1]) ?? []))
}

/** The nodes of a parsed page body, or nothing when it is not one. */
function minimark(body: unknown): MinimarkNode[] | undefined {
  if (!body || typeof body !== 'object') return undefined
  const { type, value } = body as { type?: unknown, value?: unknown }
  return type === 'minimark' && Array.isArray(value) ? value as MinimarkNode[] : undefined
}

/** Fill the agent-facing text into a parsed docs page body, in place. Safe to run twice. */
export function expandForAgents(body: unknown): void {
  minimark(body)?.forEach(node => expand(node, BLOCK_FILLERS))
}

/**
 * The blocks whose wrapper tag means nothing to an agent once they hold
 * their text, and the package-manager block, which holds its npm block.
 */
const FILLED = new Set([...Object.keys(BLOCK_FILLERS), ...Object.keys(HOME_FILLERS), PM_TAG])

/** Replace each filled block with its children, at any depth. */
function unwrap(nodes: MinimarkNode[]): void {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!
    if (typeof node === 'string') continue
    const children = node.slice(2) as MinimarkNode[]
    unwrap(children)
    // What the build wrote on a table is for the page's styles (modules/docs-pages.ts).
    if (node[0] === 'table') delete node[1].style
    if (FILLED.has(node[0])) nodes.splice(i, 1, ...children)
    else node.splice(2, node.length - 2, ...children)
  }
}

/** What each header key is called where an agent reads it. */
const KEY_TEXT = { playground: 'Try it live in the playground', api: 'API reference', source: 'Source' } as const

/** The first word of the header line, which tells an opened twin from one that is not. */
const HEADER_START = 'Version: '

/** A page as the twin hook hands it over: its route, its kind and status, and its keys. */
export type TwinPage = { [Key in keyof PageKeyFields]?: unknown } & { path?: unknown, kind?: unknown, status?: unknown }

/**
 * A page's header as an agent reads it: the release line these docs
 * describe, the page's tab, kind and status; where to go from a page found
 * on its own, the index and the core skill; that its commands are npm's;
 * then its keys (Try live, API, Source) as links.
 */
function twinHeader(page: TwinPage): MinimarkNode[] {
  const text = (value: unknown) => typeof value === 'string' && value ? value : undefined
  const path = text(page.path)
  const tab = path ? tabOf(path) : undefined
  const kind = text(page.kind)
  const facts = [
    `${HEADER_START}nuxt-backend ${DOCS_VERSION.line}${DOCS_VERSION.released ? '' : ' (not on npm yet)'}`,
    ...(tab ? [`Tab: ${tab.title}`] : []),
    ...(kind ? [`Kind: ${kind}`, `Status: ${text(page.status) ?? 'stable'}`] : []),
  ]
  const keys = pageKeys({ playground: text(page.playground), api: text(page.api), source: text(page.source) })
  const header: MinimarkNode[] = [
    ['p', {}, facts.join(' · ')],
    ['p', {}, 'Every page: ', link('/llms.txt', 'llms.txt'), ' · Skill for coding agents: ', link(CORE_SKILL_URL, CORE_SKILL.name)],
    ['p', {}, PM_NOTE],
  ]
  if (keys.length) header.push(['ul', {}, ...keys.map(({ name, to }) => item(link(to, KEY_TEXT[name])))])
  return header
}

/**
 * Ready the copy of a page nuxt-agent-discovery prints as its twin, in
 * place: the homepage's blocks get their text, every filled block gives up
 * its wrapper, and the page opens with its header, under the title and the
 * description the module puts first. Safe to run twice.
 */
export function openTwin(body: unknown, page: TwinPage): void {
  const nodes = minimark(body)
  if (!nodes) return
  nodes.forEach(fillHome)
  unwrap(nodes)
  const at = Array.isArray(nodes[0]) && nodes[0][0] === 'h1' ? 1 : 0
  const first = nodes[at]
  if (Array.isArray(first) && first[0] === 'p' && typeof first[2] === 'string' && first[2].startsWith(HEADER_START)) return
  nodes.splice(at, 0, ...twinHeader(page))
}
