import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCommand } from 'citty'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { main } from '../../src/cli/main'
import { BILLING_CAPABILITIES } from '../../src/convex/billing/providers/capabilities'
import { BILLING_PROVIDER_NAMES } from '../../src/convex/billing/providers/types'
import { CAPABILITY_NAMES } from '../../src/convex/core/capabilities'
import { CAPABILITIES } from '../../src/convex/core/capabilities/registry'
import { FINDINGS } from '../../src/diagnostics/findings'
import { docsClient, docsTools } from '../../src/mcp/docs'
import { projectTools } from '../../src/mcp/project'
import { writeTools } from '../../src/mcp/writes'
import { TASK_SKILLS } from '../../src/guidance/skills'
import { BACKEND_FILE_TEMPLATES } from '../../src/templates'
import { useCopy } from '../../website/composables/useCopy'
import * as shared from '../../website/shared/console'
import { AGENT_PROVIDERS } from '../../website/shared/agent-links'
import { AGENT_FILES_COMMAND, HOME_AGENT_TOOLS, HOME_AGENTS, HOME_CALLS, HOME_CAPABILITIES, HOME_FEATURES, HOME_FILES, HOME_FINDINGS, HOME_FUNCTIONS, HOME_GROUPS, HOME_MCP_TOOLS, HOME_PROVIDER_ROWS, HOME_PROVIDERS, HOME_SKILLS, HOME_TALLY, HOME_WIRES, inWords } from '../../website/shared/home'
import { CONSOLE_RUNS, consoleCommand, type ConsoleRun } from '../../website/shared/console'
import { SESSIONS } from '../../website/shared/home-sessions'
import * as pixels from '../../website/shared/pixels'
import { CAPABILITY_ICONS, PASSKEY_ICON } from '../../website/shared/pixels'
import { CAPABILITY_MOTION } from '../../website/shared/pixel-motion'
import { convertCommand, PACKAGE_MANAGERS, runWith } from '../../website/shared/pm'
import { SITE } from '../../website/shared/site'
import { withoutComments } from '../helpers/html'
import { BACKEND_CALL, namedComponents, reachableComponents, siteComponents } from './components'
import { contentFile, frontmatter, read, walk } from './helpers'
import { component, homeConsole, npm, parts, renderComponent } from './sfc'

// The homepage says what the package does in its own words and shows its
// CLI's real output, so both are held to the code: each of its keys shows what
// `doctor --only <capability>` prints for a configured app, line for line; the
// install line is the Quickstart's; and the site's one description is the
// same everywhere. Nothing on it is live: it never loads the backend
// client, and its links into the playground leave the client's chunks
// alone until a reader reaches for them.

// The configured app the console shows: a dev deployment with every env var
// set, its routes mounted, a billing catalog of two
// plans and a provider that answers.
const DEPLOYED_ENV = ['AUTH_SECRET', 'SITE_URL', 'BACKEND_ENVIRONMENT', 'EMAIL_API_KEY', 'EMAIL_FROM', 'EMAIL_WEBHOOK_SECRET', 'BILLING_ACCESS_TOKEN', 'BILLING_WEBHOOK_SECRET']
vi.mock('#hub/convex-cli', () => ({
  runConvex: vi.fn(async (_rootDir: string, args: string[]) => {
    if (args[0] === 'env') return { stdout: `${DEPLOYED_ENV.join('\n')}\n`, stderr: '' }
    if (args[0] === 'function-spec') return { stdout: JSON.stringify({ url: 'https://happy-otter-123.convex.cloud', functions: [] }), stderr: '' }
    if (args.includes('backend:authConfig')) return { stdout: JSON.stringify({ paths: { auth: '/api/auth', acceptInvitation: '/accept-invitation', keepAccount: '/account/keep', security: '/security', waitlist: '/waitlist' } }), stderr: '' }
    return { stdout: '', stderr: '' }
  }),
}))
vi.mock('../../src/cli/billing', async original => ({
  ...await original<typeof import('../../src/cli/billing')>(),
  readBillingOrganizationState: async () => ({ slug: 'acme', allowMultipleSubscriptions: false, prorationBehavior: 'prorate', benefitRevocationGracePeriod: 0, preventTrialAbuse: true, portal: { updatePlan: true, pause: false }, featureKindByKey: {}, memberModel: true, membersReadable: true, customerEmailsOff: [], productByKey: {} }),
}))

/** What the terminal prints for a run, line by line: each finding, its fix indented under a warning, a blank line and the summary. */
function transcript({ lines }: ConsoleRun): string[] {
  const problems = lines.filter(line => line.status !== 'pass')
  return [
    ...lines.flatMap(line => [`${{ pass: '✓', warn: '⚠', fail: '✗' }[line.status]} ${line.title}: ${line.message}`, ...(line.fixHint ? [`    ↳ ${line.fixHint}`] : [])]),
    '',
    problems.length ? `${problems.length} finding${problems.length === 1 ? '' : 's'}: ${problems.map(line => line.id).join(', ')}` : `${lines.length} check${lines.length === 1 ? '' : 's'} ✓`,
  ]
}

describe('the console', () => {
  let app: string
  // The deployment and the provider are read through the CLI's own env: none
  // from the machine running the tests may stand in for the app's.
  const MACHINE_ENV = ['NUXT_PUBLIC_BACKEND_SITE_URL', 'NUXT_PUBLIC_BACKEND_URL', 'NUXT_PUBLIC_CONVEX_URL', 'CONVEX_DEPLOYMENT', 'CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT_TOKEN', ...DEPLOYED_ENV]

  beforeAll(() => {
    app = mkdtempSync(join(tmpdir(), 'homepage-console-'))
    mkdirSync(join(app, 'backend'))
    writeFileSync(join(app, 'nuxt.config.mjs'), 'export default {}\n')
    writeFileSync(join(app, '.env.local'), 'CONVEX_DEPLOYMENT=dev:happy-otter-123\nBILLING_ACCESS_TOKEN=polar_oat_example\n')
    // backend.ts turns billing and AI on, so their checks run.
    writeFileSync(join(app, 'backend/backend.ts'), 'import { defineBackend } from \'nuxt-backend/server\'\nimport { config } from \'./config.generated\'\n\nexport * from \'nuxt-backend/api\'\n\nexport const backend = defineBackend({ ...config, billing: {}, ai: {} })\n')
    writeFileSync(join(app, 'backend/billing.catalog.ts'), 'export default { plans: { pro: { name: \'Pro\', prices: { month: 1000 } }, team: { name: \'Team\', prices: { month: 3000 } } } }\n')
  })
  afterAll(() => rmSync(app, { recursive: true, force: true }))
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  /** What `npx nuxt-backend doctor --only <capability>` prints for the app, line by line. */
  async function doctor(capability: string): Promise<string[]> {
    for (const name of MACHINE_ENV) vi.stubEnv(name, undefined)
    // The webhook routes answer the unsigned probe as a mounted route does.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('unsigned', { status: 401 })))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await runCommand(main, { rawArgs: ['doctor', '--only', capability, '--cwd', app] })
    return log.mock.calls.map(call => call.join(' ')).join('\n').split('\n')
  }

  it.each(CONSOLE_RUNS.map(run => [run.capability, run] as const))('%s: shows what `doctor --only` prints, every line in order, and its summary', async (capability, run) => {
    expect(CAPABILITY_NAMES).toContain(capability)
    expect(consoleCommand(run)).toBe(`npx nuxt-backend doctor --only ${capability}`)
    expect(transcript(run)).toEqual(await doctor(capability))
  }, 30_000)

  it.each(CONSOLE_RUNS.map(run => [run.capability, run] as const))('%s: links to docs that exist', (_capability, run) => {
    expect(() => contentFile(run.docs)).not.toThrow()
  })

  it('has a key for each capability a configured app checks clean', () => {
    expect(CONSOLE_RUNS.map(run => run.capability)).toEqual(['auth', 'billing', 'email', 'ai', 'protection', 'monitoring'])
  })

  // The terminal opens on the run with something to do, so there has to be one,
  // and a clean one beside it to show what the end of the work looks like.
  it('has a run with a finding, and its fix, and clean ones', () => {
    const findings = CONSOLE_RUNS.flatMap(run => run.lines.filter(line => line.status !== 'pass'))
    expect(findings).toHaveLength(1)
    expect(findings[0]!.fixHint).toBeTruthy()
  })
})

/** Server-rendered markup without the fragment comments Vue marks it with. */
const markup = (html: string) => html.split('<!--[-->').join('').split('<!--]-->').join('')

/** The home console rendered with `capability`'s key down, from the page's runs or `from`. */
async function renderConsole(capability: string, from?: readonly ConsoleRun[]): Promise<string> {
  const { root, components } = homeConsole(capability, from)
  return markup(await renderComponent(root, {}, components))
}

/** The command line, as the agents section and the closing mill it in. */
const commandLine = () => ({
  HomeCommandLine: component('website/components/home/CommandLine.vue', npm.modules, npm.globals),
  CopyKey: component('website/components/CopyKey.vue', { '~~/shared/pixels': pixels }, { useCopy }),
})

describe('the doctor on its glass', () => {
  const words = (html: string) => withoutComments(html).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
    .replaceAll('&#39;', '\'').replaceAll('&quot;', '"').replaceAll('&amp;', '&')

  // The page is served with the run already out, and it is the terminal's own
  // words: the command, every line, and the summary, which `the console` above
  // holds to what the doctor prints.
  it.each(CONSOLE_RUNS.map(run => [run.capability, run] as const))('%s: prints the command and what it answers, word for word', async (capability, run) => {
    const said = words(await renderConsole(capability, [run]))
    expect(said).toContain(`${consoleCommand(run)} `)
    const plain = transcript(run).map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean)
    let from = 0
    for (const line of plain) {
      const at = said.indexOf(line, from)
      expect(at, line).toBeGreaterThan(-1)
      from = at + line.length
    }
  })

  // One colour to a screen: amber is the glass's, never a line's.
  it('turns the whole device amber for a finding, and stays green for a clean run', async () => {
    const lit = async (capability: string) => (await renderConsole(capability)).match(/class="[^"]*\blcd-warn\b[^"]*"/g)?.length ?? 0
    expect(await lit('billing')).toBe(2)
    expect(await lit('auth')).toBe(0)
  })
})

describe('the install line', () => {
  // The hero opens on a new app, and the tab beside it has the line for one
  // that is there already: the Quickstart's two tabs.
  it.each([['New app', SITE.starter.npm], ['Existing app', SITE.install]])('is the Quickstart\'s first command for "%s"', (label, command) => {
    const quickstart = read(contentFile('/docs/start/quickstart'))
    expect(quickstart.match(new RegExp(`label="${label}"[^\\n]*\\n\`\`\`bash\\n([^\\n]+)`))?.[1]).toBe(command)
  })

  // The converter is too much code for the homepage, so the site keeps the
  // starter's command written out for every package manager.
  it('starts an app with every package manager as the docs convert it', () => {
    expect(SITE.starter).toEqual(Object.fromEntries(PACKAGE_MANAGERS.map(pm => [pm, convertCommand(SITE.starter.npm, pm)])))
  })

  // Clipped, it lost the package name on every phone, and most in the
  // closing plate, which leaves it less room than the hero.
  it('wraps where it does not fit', () => {
    const source = read('website/components/home/CommandLine.vue')
    const line = source.match(/<code\s+class="([^"]+)"/)?.[1]
    expect(line?.split(' ')).toContain('wrap-anywhere')
    expect(line?.split(' ')).not.toContain('truncate')
    expect(line).not.toMatch(/whitespace-nowrap|text-nowrap/)
  })

  // The line shows and copies the reader's own package manager, and only the
  // word that runs a binary changes: what the docs' converter says too.
  it('and the other commands read for every package manager as the docs convert them', () => {
    for (const command of [SITE.install, AGENT_FILES_COMMAND, ...CONSOLE_RUNS.map(consoleCommand)]) {
      for (const pm of PACKAGE_MANAGERS) expect(runWith(pm, command), pm).toBe(convertCommand(command, pm))
    }
  })

  it('says how a copy went, in a status a screen reader reads once', () => {
    expect(read('website/components/CopyKey.vue')).toMatch(/role="status"/)
  })

  it('copies, or says it could not, then falls quiet', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'))
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const scope = effectScope()
    try {
      const { state, copy } = scope.run(() => useCopy(1600))!
      await copy(SITE.install)
      expect(writeText).toHaveBeenCalledWith(SITE.install)
      expect(state.value).toBe('copied')
      await copy(SITE.install)
      expect(state.value).toBe('failed')
      vi.advanceTimersByTime(1600)
      expect(state.value).toBe('idle')
    }
    finally {
      scope.stop()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })
})

// The other sections are made of the shared parts (website/design.md §6),
// with no recipe of their own: the screens are `lcd`s, what is lit on them
// is `px`, and a title outside them is a SectionHead.
describe('the sections around the console', () => {
  const LEGACY = ['engraved', 'engraved-sm', 'embossed', 'embossed-sm', 'noise', 'hbtn', 'hbtn--primary', 'eyebrow']
  it.each(['Features', 'Capabilities', 'Wiring', 'Providers', 'Agents', 'ClosingCta'])('%s has no style block, no hand-rolled label and no legacy recipe', (name) => {
    const source = read(`website/components/home/${name}.vue`)
    expect(source).not.toMatch(/<style\b|text-transform|\buppercase\b|letter-spacing|tracking-/)
    const classes = [...source.matchAll(/\sclass="([^"]*)"/g)].flatMap(([, list]) => list!.split(/\s+/))
    expect(classes.filter(name => LEGACY.includes(name))).toEqual([])
    expect(/<Lcd\b|<HomeInstrument\b|<LazyHomeAgentSession\b/.test(source) || classes.some(name => name === 'lcd' || name === 'keycap'), 'shows a screen, or the services as keys').toBe(true)
    expect(source.includes('<HomeSectionHead') || /<h2 [\s\S]*?class="px relay block"/.test(source), 'has its title').toBe(true)
  })
})

describe('the features at work', () => {
  it('are each a capability of the registry, once, with a docs page of its own', () => {
    const names = HOME_FEATURES.map(feature => feature.capability)
    expect(new Set(names).size).toBe(names.length)
    for (const { capability, docs } of HOME_FEATURES) {
      expect(CAPABILITY_NAMES).toContain(capability)
      expect(() => contentFile(docs), docs).not.toThrow()
    }
  })

  // The code line is the docs' own call, so a rename in the API fails here.
  it.each(HOME_FEATURES.map(feature => [feature.capability, feature] as const))('%s names a call its docs make', (capability, { docs }) => {
    const code = HOME_CALLS[capability]
    const call = code.match(/backend\.\w+\.\w+|use\w+|definePageMeta/)?.[0]
    expect(call).toBeDefined()
    const folder = contentFile(docs).replace(/\/index\.md$/, '')
    const pages = folder.endsWith('.md') ? [folder] : walk(folder, ['.md'])
    expect(pages.map(file => read(file)).join('\n')).toContain(call!)
  })

  it('have an icon of nine rows by nine dots per capability', () => {
    expect(Object.keys(CAPABILITY_ICONS)).toEqual(CAPABILITY_NAMES)
    for (const [name, icon] of Object.entries({ ...CAPABILITY_ICONS, passkey: PASSKEY_ICON })) {
      expect(icon, name).toHaveLength(9)
      for (const row of icon) expect(row, name).toMatch(/^[#.]{9}$/)
    }
  })

  // Each moves in its own way (shared/pixel-motion.ts), through whole frames.
  it('have a motion of their own per icon', () => {
    expect(Object.keys(CAPABILITY_MOTION).sort()).toEqual([...CAPABILITY_NAMES].sort())
    const played = Object.entries(CAPABILITY_MOTION).map(([name, frames]) => {
      expect(frames.length, name).toBeGreaterThan(1)
      for (const frame of frames) {
        expect(frame, name).toHaveLength(9)
        for (const row of frame) expect(row, name).toMatch(/^[#.]{9}$/)
      }
      return JSON.stringify(frames)
    })
    expect(new Set(played).size).toBe(played.length)
  })
})

describe('the capabilities', () => {
  it('are every one of the registry, in its order, once', () => {
    expect(HOME_CAPABILITIES.map(entry => entry.capability)).toEqual(CAPABILITY_NAMES)
  })

  // The light is the docs page's own status: one that turns experimental,
  // or stable, turns its plaque with it, and a page ahead of the code has
  // no light to show.
  it.each(HOME_CAPABILITIES.map(entry => [entry.capability, entry] as const))('%s links to a docs page of its status', (_capability, { docs, status }) => {
    const said = frontmatter(read(contentFile(docs))).status
    expect(said === 'experimental' ? said : 'available').toBe(status)
    expect(said).not.toBe('planned')
  })

  it('stand in groups of one size, each group used', () => {
    const sizes = HOME_GROUPS.map(group => HOME_CAPABILITIES.filter(entry => entry.group === group).length)
    expect(new Set(sizes).size).toBe(1)
    expect(sizes[0]).toBeGreaterThan(1)
  })

  // A plate names who runs the service: the registry's own providers, less
  // the libraries among them, and every billing provider where one is Polar.
  it.each(HOME_CAPABILITIES.map(entry => [entry.capability, entry] as const))('%s names who runs it as the registry does', (capability, { by }) => {
    const providers: string[] = CAPABILITIES[capability as keyof typeof CAPABILITIES].providers.map(provider => provider.name)
    const names = by.map(provider => provider.name)
    if (capability === 'billing' || capability === 'analytics') expect(names).toEqual(HOME_PROVIDERS.map(provider => provider.name))
    else expect(names.filter(name => !providers.includes(name))).toEqual([])
    expect(names.length).toBeGreaterThan(0)
  })

  it('and the billing providers are counted from the registries', () => {
    expect(HOME_TALLY).toBe(`One module · ${inWords(CAPABILITY_NAMES.length)} capabilities · ${inWords(BILLING_PROVIDER_NAMES.length)} billing providers`)
  })
})

describe('the wiring', () => {
  const page = read('website/content/index.md')

  it('shows every line of code of the starter\'s backend.ts', () => {
    const shown = page.match(/::home-wiring\n[\s\S]*?```ts \[backend\/backend\.ts\]\n([\s\S]*?)\n```/)?.[1]
    const code = (text: string) => text.split('\n').filter(line => line && !line.startsWith('//'))
    expect(code(shown!)).toEqual(code(read('templates/starter/backend/backend.ts')))
    expect(shown).not.toContain('//')
  })

  // A phone hides the rest by their places in the file, before the page is alive.
  it('shows the three lines alone on a phone', () => {
    const file = page.match(/```ts \[backend\/backend\.ts\]\n([\s\S]*?)\n```/)![1]!.split('\n')
    expect(read('website/components/home/Wiring.vue')).toContain('max-sm:[&_.line:is(:nth-child(-n+3),:nth-child(odd))]:hidden')
    expect(file.filter((_line, index) => index >= 3 && index % 2 === 1)).toEqual(HOME_WIRES.map(wire => wire.line))
  })

  it('names every file init writes, once, and one as the app\'s own', () => {
    expect(HOME_FILES.flatMap(group => group.files).sort()).toEqual(Object.keys(BACKEND_FILE_TEMPLATES).sort())
    expect(HOME_FILES.find(group => group.owner === 'Yours')?.files).toEqual(['backend.ts'])
    for (const file of HOME_FILES.find(group => group.owner === 'Managed')!.files) expect(read(`templates/starter/backend/${file}`), file).toMatch(/^\/\/ nuxt-backend: managed/)
  })

  it('counts what each line of code brings, in the file\'s order', () => {
    const code = read('templates/starter/backend/backend.ts').split('\n').filter(line => line.startsWith('export'))
    expect(HOME_WIRES.map(wire => wire.line)).toEqual(code)
    expect(HOME_WIRES.at(-1)!.count).toBe(HOME_WIRES.at(-1)!.line.match(/\{([^}]*)\}/)![1]!.split(',').length)
  })

  it('counts the public functions the starter\'s lock lists, each in one group', () => {
    const lock = JSON.parse(read('templates/starter/backend/api.lock.json')) as { functions: Record<string, string> }
    expect(HOME_FUNCTIONS).toBe(Object.keys(lock.functions).length)
    const groups = HOME_WIRES[0]!.parts.map(part => 'count' in part ? part.count : Number.NaN)
    expect(groups.reduce((sum, count) => sum + count, 0)).toBe(HOME_FUNCTIONS)
    expect(groups, 'the largest first').toEqual([...groups].sort((a, b) => b - a))
  })

  it('names the keys and the builders the file\'s own comments and code name', () => {
    const code = read('templates/starter/backend/backend.ts')
    const [, setup, builders] = HOME_WIRES
    expect(setup!.parts.map(part => part.name)).toEqual([...code.match(/or to change one: ([^\n]+)/)![1]!.matchAll(/`(\w+)`/g)].map(([, key]) => key))
    expect(builders!.parts.map(part => part.name)).toEqual(builders!.line.match(/\{([^}]*)\}/)![1]!.split(',').map(name => name.trim()))
  })
})

describe('the providers', () => {
  it('are the registry\'s, and each cell says its value', () => {
    expect(HOME_PROVIDERS.map(provider => provider.id)).toEqual(BILLING_PROVIDER_NAMES)
    const values = Object.fromEntries(HOME_PROVIDER_ROWS.map(row => [row.name, row.cells.map(cell => cell.text)]))
    const of = (pick: (capabilities: (typeof BILLING_CAPABILITIES)['polar']) => string) => BILLING_PROVIDER_NAMES.map(name => pick(BILLING_CAPABILITIES[name]))
    expect(values).toEqual({
      'Pause a subscription': of(({ pause }) => ({ 'until-date': 'Until a date', 'until-resumed': 'Until resumed', 'none': 'No' })[pause]),
      'Refunds': of(({ refunds }) => ({ partial: 'Any amount', full: 'Whole orders', none: 'No' })[refunds]),
      'Invoices': of(({ invoices }) => ({ link: 'Hosted page', pdf: 'PDF', none: 'By email' })[invoices]),
      'Usage billing past the credits': of(({ meters }) => meters ? 'Yes' : 'No'),
      'Several currencies': of(({ currencies }) => currencies ? 'Yes' : 'No'),
    })
  })

  it('know the default one: the only one whose docs are not experimental', () => {
    for (const { id, name, standard } of HOME_PROVIDERS) expect(frontmatter(read(contentFile(`/docs/build/billing/providers/${id}`))).status !== 'experimental', name).toBe(standard)
  })

  // Every lamp is the code's own answer, and the glass says which provider is
  // the default and which the docs still call experimental.
  it('say the status of the one picked, and lead to the whole matrix', () => {
    const source = read('website/components/home/Providers.vue')
    expect(source).toContain('to="/docs/build/billing/providers"')
    expect(source).toContain('picked.standard ? \'Default\' : \'Experimental\'')
  })
})

describe('the figures and the commands', () => {
  it('count the doctor\'s findings, and the ones that fail production', () => {
    const findings = Object.values(FINDINGS)
    expect(HOME_FINDINGS).toEqual({ all: findings.length, failProduction: findings.filter(finding => finding.prod === 'fail').length })
  })

  it('count the task skills the package ships', () => {
    expect(HOME_AGENT_TOOLS.map(tool => tool.body).join(' ')).toContain(`${inWords(TASK_SKILLS.length)} task skills`)
    expect(HOME_SKILLS).toEqual(TASK_SKILLS.map(skill => skill.name.replace('nuxt-backend-', '')))
  })

  // A number typed into a block goes stale with the next release.
  it('are never typed into a block', () => {
    for (const file of walk('website/components/home', ['.vue'])) {
      const template = read(file).split('<template>\n').slice(1).join('')
      const words = withoutComments(template).replace(/"[^"]*"/g, '').replace(/<[^>]*>|\{\{[^}]*\}\}/g, ' ')
      expect(words.match(/\b(?:\d+|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/gi), file).toBeNull()
    }
  })

  it('name the developer MCP server\'s tools, and which of them write', () => {
    const tools = [...projectTools(), ...docsTools(docsClient()), ...writeTools()]
    expect([...HOME_MCP_TOOLS.reads].sort()).toEqual(tools.filter(tool => tool.readOnly).map(tool => tool.name).sort())
    expect([...HOME_MCP_TOOLS.writes].sort()).toEqual(tools.filter(tool => !tool.readOnly).map(tool => tool.name).sort())
  })

  it('name the coding agents the docs do', () => {
    const page = read(contentFile('/docs/start/agents'))
    for (const { name } of HOME_AGENTS) expect(page).toContain(name)
  })

  it('offer the install by an agent on the first screen, and a key for each where the agents are', () => {
    expect(read('website/components/home/Hero.vue')).toContain('<HomeInstall')
    const install = read('website/components/home/Install.vue')
    expect(read('website/components/home/Agents.vue')).toContain('<HomeAgentKeys')
    expect(install).toContain('<HomePromptLine')
    expect(read('website/components/home/PromptLine.vue')).toContain(':text="AGENT_PROMPT"')
    const links = new Set(AGENT_PROVIDERS.map(provider => provider.agent))
    for (const { name } of HOME_AGENTS) expect(links).toContain(name)
  })

  // What the agent on the screen does is what the docs tell it to: a task
  // skill, the docs' own lines in order on one page, and a check that says
  // something about them.
  it.each(SESSIONS.map(session => [session.key, session] as const))('%s: plays a session the docs would write', (_key, session) => {
    expect(HOME_SKILLS).toContain(session.skill)
    const pages = walk('website/content/docs', ['.md']).map(file => read(file).split('\n').map(line => line.trim()))
    const written = session.wrote.map(line => line.trim())
    const inOrder = (page: string[]) => written.reduce((from, line) => from < 0 ? -1 : page.findIndex((text, index) => index >= from && text.includes(line)) + 1 || -1, 0) > 0
    expect(pages.some(inOrder), written.join(' ⏎ ')).toBe(true)
    const [, only] = session.check.match(/^doctor(?: --only (\w+))?$/)!
    if (only) expect(CONSOLE_RUNS.map(run => run.capability)).toContain(only)
  })

  it('run commands the CLI has', () => {
    const said = [...walk('website/components/home', ['.vue']).map(file => read(file)), read('website/shared/home.ts')].join('\n')
    const commands = [...said.matchAll(/npx nuxt-backend ([a-z]+)/g)].map(([, command]) => command!)
    expect(AGENT_FILES_COMMAND).toBe('npx nuxt-backend init --agents')
    expect(new Set(commands)).toEqual(new Set(['doctor', 'init']))
    for (const command of commands) expect(Object.keys(main.subCommands!)).toContain(command)
  })

  it('link to docs that exist', () => {
    const links = [
      ...HOME_AGENT_TOOLS.map(tool => tool.docs),
      ...HOME_FEATURES.map(feature => feature.docs),
      ...HOME_WIRES.map(wire => wire.docs),
      ...walk('website/components/home', ['.vue']).flatMap(file => [...read(file).matchAll(/\sto="(\/docs\/[^"]+)"/g)].map(([, to]) => to!)),
    ]
    expect(links.length).toBeGreaterThan(8)
    for (const to of links) expect(() => contentFile(to.split('#')[0]!), to).not.toThrow()
  })

  // The words under a screen, a phrase of a paragraph, or the book on a
  // screen: never the same green "read more" under every block.
  it('lead to the docs from every block that has a page, without a "read more"', () => {
    const way = { Features: '<HomeWords', Agents: '<HomeWords', Doctor: '<DocsLink', Wiring: '<HomeManual', Providers: '<HomeManual' }
    for (const [name, part] of Object.entries(way)) expect(read(`website/components/home/${name}.vue`), name).toContain(part)
    for (const file of walk('website/components/home', ['.vue'])) expect(read(file), file).not.toMatch(/read more/i)
  })
})

describe('the closing', () => {
  const closing = read('website/components/home/ClosingCta.vue')

  // The Quickstart starts the app with one command and nothing to fill in.
  it('says what the Quickstart says', () => {
    const quickstart = read(contentFile('/docs/start/quickstart'))
    expect(quickstart).toContain('npx nuxt-backend dev')
    expect(closing).toContain('nuxt-backend dev')
    expect(closing).not.toMatch(/Run convex dev|env vars/)
  })

  it('gets started where the hero does: the Quickstart', () => {
    const start = read('website/components/home/Hero.vue').match(/<Key\s+to="([^"]+)"/)?.[1]
    expect(start).toBe('/docs/start/quickstart')
    expect(closing).toMatch(new RegExp(`<Key\\s+to="${start}"`))
  })

  // One key of a block is lit before it is pressed (design.md §6). On the
  // homepage it is the way in, on the first screen and on the last, and what
  // copies is a CopyKey.
  it('lights the way in and no other link', () => {
    const lit = walk('website/components/home', ['.vue']).flatMap(file => [...read(file).matchAll(/<Key\s[^>]*>/g)].map(([tag]) => tag).filter(tag => /\bk-go\b|signal="go"/.test(tag)))
    expect(lit).toHaveLength(2)
    for (const tag of lit) expect(tag).toMatch(/^<Key\s+to="\/docs\/start\/quickstart"/)
    for (const name of ['Hero', 'ClosingCta']) expect(read(`website/components/home/${name}.vue`), name).toContain('signal="go"')
  })

  // The send-off is lit on the glass as the hero's title is, a line at a
  // time, with the cursor after the last.
  it('lights its title on the glass, a line at a time', async () => {
    const html = markup(await renderComponent(component('website/components/home/ClosingCta.vue', { '~~/shared/console': shared, '~~/shared/pixels': pixels, '~~/shared/site': { SITE } }), {}, { ...parts(), ...commandLine(), HomePixels: component('website/components/home/Pixels.vue') }))
    const title = html.match(/<h2[^>]*>([\s\S]*?)<\/h2>/)?.[1] ?? ''
    const lines = [...title.matchAll(/<span class="px relay block" style="--nth:\s?\d;?">([^<]+)</g)].map(([, text]) => text!)
    // A word joiner holds the package name together on a phone; it reads as nothing.
    expect(title).toContain('nuxt-\u2060backend')
    expect(lines.map(text => text.replace('\u2060', ''))).toEqual(['Install the module', 'Run nuxt-backend dev', 'Ship'])
    expect(title.match(/class="caret"/g)).toHaveLength(1)
    expect(html).toContain('aria-label="Copy the install command"')
  })
})

describe('the backend client', () => {
  const components = siteComponents()
  const chrome = [...components.keys()].filter(name => name.startsWith('App'))
  const blocks = namedComponents(read('website/content/index.md'))

  it('is never loaded by the homepage, nor by the chrome around every page', () => {
    expect(blocks).toEqual(['HomeHero', 'HomeFeatures', 'HomeCapabilities', 'HomeWiring', 'HomeConsole', 'HomeProviders', 'HomeAgents', 'HomeClosingCta'])
    const reached = reachableComponents([...blocks, ...chrome], components)
    expect([...reached.keys()]).toContain('HomeCommandLine')
    for (const [name, file] of reached) {
      expect(name, 'a live block').not.toMatch(/^(?:DeferredBackend|Live|Demo)/)
      expect(read(file), `${name} calls for the backend client`).not.toMatch(BACKEND_CALL)
    }
  })

  // A visible link prefetches its page's chunks, layout and middleware; the
  // playground's carry Better Auth and convex/browser. On intent (hover,
  // focus, touch) a reader who goes there loads them a moment early, and one
  // who does not never downloads them.
  it('is prefetched only on intent by the links into the playground', () => {
    const files = walk('website/components', ['.vue']).filter(file => /\/components\/(?:app|docs|home)\//.test(file))
    const links = files.flatMap(file => (read(file).match(/<(?:Key|NuxtLink|ULink)\b[^>]*>/g) ?? []).map(tag => [file, tag] as const))
    const intoPlayground = links.filter(([file, tag]) => /\sto="\/(?:playground|login)\b/.test(tag) || file.endsWith('/DocsPageKeys.vue'))
    expect(intoPlayground.length).toBeGreaterThanOrEqual(3)
    // A phrase that links (DocsLink) carries it for every place it is used in.
    expect(read('website/components/DocsLink.vue')).toContain('prefetch-on="interaction"')
    for (const [file, tag] of intoPlayground) expect(tag, file).toContain('prefetch-on="interaction"')
  })
})

describe('the site description', () => {
  it('is the one in shared/site.ts wherever it is repeated', () => {
    expect(read('website/nuxt.config.ts')).toContain('const siteDescription = SITE.description')
    expect(read('website/app.config.ts')).toContain(`'${SITE.description}'`)
    expect(JSON.parse(read('website/public/site.webmanifest')).description).toBe(SITE.description)
    expect(read('website/content/index.md')).toContain(`  description: ${SITE.description}\n`)
  })
})

// A title is a name, and a name takes no full stop.
describe('the titles on the page', () => {
  it('end without a full stop', () => {
    const files = walk('website/components/home', ['.vue']).map(file => read(file))
    const titles = files.flatMap(source => [...source.matchAll(/<HomeSectionHead\s+:?title="([^"]+)"/g)].map(([, title]) => title!.replaceAll('`', '')))
    expect(titles).toHaveLength(6)
    for (const title of [...titles, SITE.title, ...SITE.closing, ...HOME_FEATURES.map(feature => feature.title), ...HOME_AGENT_TOOLS.map(tool => tool.title)]) expect(title).not.toMatch(/\.$/)
  })
})

describe('the homepage title', () => {
  const template = read('website/app.config.ts').match(/titleTemplate: '([^']+)'/)?.[1]

  // The hero says SITE.title; search results and tabs say SITE.seoTitle,
  // with Docus's template after it.
  it('is its own, not the hero\'s heading', () => {
    expect(read('website/content/index.md')).toContain(`  title: ${SITE.seoTitle}\n`)
    expect(read('website/components/home/Hero.vue')).toContain('SITE.title.split(\', \')')
  })

  // The hero sets the paragraph the homepage's Markdown for agents opens with
  // as a list of names, so the two say the same things in the same order.
  it('is followed by the names in the paragraph of shared/site.ts', () => {
    const hero = read('website/components/home/Hero.vue')
    expect(hero).toContain('v-for="name in SITE.names"')
    const names = (sentence: string) => sentence.replace(/\.$/, '').split(/, | and an /).map(name => name.toLowerCase())
    expect(SITE.lead.split(' for your client app. ').flatMap(names)).toEqual(SITE.names.map(name => name.toLowerCase()))
  })

  it('reads as one title: what it does, what it runs on, the name once', () => {
    const title = template!.replace('%s', SITE.seoTitle)
    expect(title).toBe('Auth, billing, email and AI for Nuxt apps on Convex · Nuxt backend')
    expect(title).not.toMatch(/\.\s·/)
    expect(title.match(/backend/gi)).toHaveLength(1)
    expect(title).toContain('Convex')
  })
})
