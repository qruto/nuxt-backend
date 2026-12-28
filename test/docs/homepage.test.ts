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
import { AGENT_FILES_COMMAND, HOME_AGENT_TOOLS, HOME_AGENTS, HOME_CALLS, HOME_CAPABILITIES, HOME_FEATURES, HOME_FILE_USES, HOME_FILES, HOME_FINDINGS, HOME_FUNCTIONS, HOME_GROUPS, HOME_MCP_TOOLS, HOME_PROVIDER_ROWS, HOME_PROVIDERS, HOME_SKILLS, HOME_TALLY, HOME_WIRES, inWords } from '../../website/shared/home'
import { CONSOLE_RUNS, CONSOLE_PHONE_ROWS, consoleCommand, consoleTranscript, foldsOnPhone, typedRows, type ConsoleRun } from '../../website/shared/console'
import * as pixels from '../../website/shared/pixels'
import { CAPABILITY_ICONS, PASSKEY_ICON } from '../../website/shared/pixels'
import { CAPABILITY_MOTION } from '../../website/shared/pixel-motion'
import { convertCommand, PACKAGE_MANAGERS, runWith } from '../../website/shared/pm'
import { SITE } from '../../website/shared/site'
import { withoutComments } from '../helpers/html'
import { BACKEND_CALL, namedComponents, reachableComponents, siteComponents } from './components'
import { contentFile, frontmatter, read, walk } from './helpers'
import { component, homeConsole, lcdRowCount, npm, parts, renderComponent } from './sfc'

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
  readBillingOrganizationState: async () => ({ slug: 'acme', allowMultipleSubscriptions: false, prorationBehavior: 'next_period', benefitRevocationGracePeriod: 0, preventTrialAbuse: true, portal: { updatePlan: true, pause: false }, featureKindByKey: {}, memberModel: true, membersReadable: true, customerEmailsOff: [], productByKey: {} }),
}))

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
    expect(consoleTranscript(run)).toEqual(await doctor(capability))
  }, 30_000)

  it.each(CONSOLE_RUNS.map(run => [run.capability, run] as const))('%s: links to docs that exist', (_capability, run) => {
    expect(() => contentFile(run.docs)).not.toThrow()
  })

  it('has a key for each capability a configured app checks clean', () => {
    expect(CONSOLE_RUNS.map(run => run.capability)).toEqual(['auth', 'billing', 'email', 'ai', 'protection', 'monitoring'])
  })

  // The untyped rest of every row stays in the page, invisible, so the LCD
  // has the whole transcript's size from the first character typed.
  it('types without changing what the rows hold', () => {
    const texts = ['$ npx nuxt-backend doctor --only email', '✓ Email transport: on.', '', '1 check ✓']
    const total = texts.join('').length
    for (let typed = 0; typed <= total + 4; typed += 3) {
      const rows = typedRows(texts, typed)
      expect(rows.map(row => row.shown + row.rest)).toEqual(texts)
      expect(rows.map(row => row.shown).join('').length).toBe(Math.min(typed, total))
    }
    expect(typedRows(texts, Number.POSITIVE_INFINITY).map(row => row.rest)).toEqual(['', '', '', ''])
  })
})

const run = (capability: string) => CONSOLE_RUNS.find(entry => entry.capability === capability)!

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

/** A row's text: its markup with every tag stripped, until none is left. */
function textOf(html: string): string {
  let text = html
  for (let previous = ''; previous !== text;) {
    previous = text
    text = text.replace(/<[^>]*>/g, '')
  }
  return text
}

/** The rows the LCD draws, in order: each one's classes and text. */
function lcdRows(html: string): Array<{ classes: string[], text: string }> {
  return [...html.matchAll(/<div class="(lcd-row[^"]*)"[^>]*>([\s\S]*?)<\/div>/g)]
    .map(([, classes, inner]) => ({ classes: classes!.split(' '), text: textOf(inner!) }))
}

// A phone shows a long transcript folded to its first six rows and the
// summary, with a key that shows the rest; from `sm` up nothing folds, and
// a screen reader always gets the whole of it.
describe('the console on a phone', () => {
  it('folds every row past the first six but the summary, and nothing that fits', () => {
    expect(CONSOLE_PHONE_ROWS).toBe(6)
    for (const entry of CONSOLE_RUNS) {
      const count = lcdRowCount(entry.capability)
      const folded = Array.from({ length: count }, (_, index) => index).filter(index => foldsOnPhone(index, count))
      const expected = count > 7 ? Array.from({ length: count - 7 }, (_, index) => index + 6) : []
      expect(folded, entry.capability).toEqual(expected)
    }
    expect(CONSOLE_RUNS.filter(entry => lcdRowCount(entry.capability) > 7).map(entry => entry.capability)).toEqual(['billing', 'email', 'ai'])
  })

  it('draws a long transcript folded below sm only, with the fold marked above the summary', async () => {
    const rows = lcdRows(await renderConsole('billing'))
    const drawn = rows.filter(row => !row.classes.includes('sm:hidden'))
    expect(drawn).toHaveLength(lcdRowCount('billing'))
    expect(drawn.map(row => row.classes.includes('max-sm:hidden'))).toEqual(drawn.map((_, index) => index >= 6 && index < drawn.length - 1))
    // Every fold is a phone variant, so a wider screen draws what it did.
    expect(rows.flatMap(row => row.classes).filter(name => /hidden/.test(name) && !/^(?:max-sm:|sm:)hidden$/.test(name))).toEqual([])
    const mark = rows.findIndex(row => row.classes.includes('sm:hidden'))
    expect(mark).toBe(rows.length - 2)
    expect(rows[mark]!.text.trim()).toBe('…')
  })

  it('puts a key under the glass that says how many lines there are and controls the LCD', async () => {
    const html = await renderConsole('billing')
    // The key's label, without the comments a server render leaves around a slot.
    const key = html.match(/<button[^>]*aria-controls="([^"]+)"[^>]*>((?:<!--[^>]*-->|[^<])*)<\/button>/)
    expect(withoutComments(key![2]!).trim()).toBe(`Show all ${lcdRowCount('billing')} lines`)
    expect(key?.[0]).toContain('aria-pressed="false"')
    expect(key?.[0]).toMatch(/class="[^"]*\bsm:hidden\b/)
    const lcd = html.match(new RegExp(`<div[^>]*\\bid="${key![1]}"[^>]*>`))?.[0]
    expect(lcd).toContain('aria-label="Doctor output"')
  })

  it('reads a screen reader every line of the transcript, folded or not', async () => {
    const html = await renderConsole('billing')
    const read = [...(html.match(/<ol class="sr-only">([\s\S]*?)<\/ol>/)?.[1] ?? '').matchAll(/<li>([\s\S]*?)<\/li>/g)].map(([, text]) => text!.trim())
    expect(read).toEqual([`$ ${consoleCommand(run('billing'))}`, ...consoleTranscript(run('billing')).filter(Boolean)].map(line => line.trim().replace(/'/g, '&#39;').replace(/"/g, '&quot;')))
  })

  it('folds nothing and draws no key when the transcript fits', async () => {
    // Every run the page has folds; a short transcript stands in.
    const short: ConsoleRun = { capability: 'agents', label: 'Agents', docs: '/docs/start/agents', lines: [{ id: 'agent-login-path', status: 'pass', title: 'Agent sign-in route', message: 'Agent authorizations and the sign-in page agree on /login.' }] }
    const html = await renderConsole('agents', [short])
    expect(lcdRows(html)).toHaveLength(3)
    expect(html).not.toMatch(/max-sm:hidden|Show all/)
  })
})

describe('the install line', () => {
  // The hero installs into an app you already have: the Quickstart's
  // existing-app tab, beside the starter template's.
  it('is the Quickstart\'s first command for an existing app', () => {
    const quickstart = read(contentFile('/docs/start/quickstart'))
    const existingApp = quickstart.match(/label="Existing app"[^\n]*\n```bash\n([^\n]+)/)?.[1]
    expect(existingApp).toBe(SITE.install)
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
    expect(/<Lcd\b|<HomeInstrument\b|<LazyHomeAgentSession\b/.test(source) || classes.includes('lcd'), 'shows a screen').toBe(true)
    expect(source.includes('<HomeSectionHead') || /<h2 [\s\S]*?class="px block"/.test(source), 'has its title').toBe(true)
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

  it('shows the starter\'s backend.ts, whole', () => {
    const shown = page.match(/::home-wiring\n[\s\S]*?```ts \[backend\/backend\.ts\]\n([\s\S]*?)\n```/)?.[1]
    expect(shown).toBe(read('templates/starter/backend/backend.ts').trimEnd())
    expect(shown).toContain('defineBackend(config)')
  })

  // The other files open in the editor too, as the starter holds them; the
  // lock is long, so its first lines stand for it.
  it('shows every other file as the starter holds it, and says what each is for', () => {
    const files = HOME_FILES.flatMap(group => group.files)
    const fences = Object.fromEntries([...page.match(/::home-wiring\n([\s\S]*?)\n::\n/)![1]!.matchAll(/```\w+ \[backend\/([^\]]+)\]\n([\s\S]*?)\n```/g)].map(([, name, code]) => [name!, code!]))
    expect(Object.keys(fences)).toEqual(files)
    for (const [name, code] of Object.entries(fences)) expect(read(`templates/starter/backend/${name}`), name).toContain(code.replace(/\n\s*…$/, ''))
    expect(Object.keys(HOME_FILE_USES)).toEqual(files.filter(name => name !== 'backend.ts'))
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

  // Nothing here may read as proven on a provider: the table is the code's
  // own answer. The four stand on one level, and one line under them says
  // which is the default and what the docs still call experimental.
  it('say the table is what the adapters support, link the matrix, and say what is experimental', () => {
    const source = read('website/components/home/Providers.vue').replace(/\s+/g, ' ')
    expect(source).toContain('what each adapter supports in code')
    expect(source).toContain('to="/docs/build/billing/providers"')
    expect(source).toMatch(/is the default\. .* are experimental\./)
    expect(source.match(/provider\.standard/g), 'no column of its own for the default').toHaveLength(2)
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

  it('run commands the CLI has', () => {
    const said = [...walk('website/components/home', ['.vue']).map(file => read(file)), read('website/shared/home.ts')].join('\n')
    const commands = [...said.matchAll(/npx nuxt-backend ([a-z]+)/g)].map(([, command]) => command!)
    expect(AGENT_FILES_COMMAND).toBe('npx nuxt-backend init --agents')
    expect(new Set(commands)).toEqual(new Set(['doctor', 'init']))
    for (const command of commands) expect(Object.keys(main.subCommands!)).toContain(command)
  })

  it('link to docs that exist', () => {
    const links = [
      ...HOME_AGENT_TOOLS.map(tool => tool.link.to),
      ...HOME_FEATURES.map(feature => feature.docs),
      ...walk('website/components/home', ['.vue']).flatMap(file => [...read(file).matchAll(/\sto="(\/docs\/[^"]+)"/g)].map(([, to]) => to!)),
    ]
    expect(links.length).toBeGreaterThan(8)
    for (const to of links) expect(() => contentFile(to.split('#')[0]!), to).not.toThrow()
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

  // GO is the one primary key on a page (design.md §6): it takes the reader
  // from the hero to the Quickstart, and what copies is a CopyKey.
  it('leaves the page\'s one GO key to the hero\'s way in', () => {
    const lit = walk('website/components/home', ['.vue']).filter(file => /signal="go"/.test(read(file)))
    expect(lit.map(file => file.slice(file.lastIndexOf('/') + 1))).toEqual(['Hero.vue'])
    expect(read('website/components/home/Hero.vue')).toMatch(/<Key\s+to="\/docs\/start\/quickstart"\s+signal="go"/)
    expect(read('website/components/home/Hero.vue').match(/signal="go"/g)).toHaveLength(1)
  })

  // The send-off is lit on the glass as the hero's title is, a line at a
  // time, with the cursor after the last.
  it('lights its title on the glass, a line at a time', async () => {
    const html = markup(await renderComponent(component('website/components/home/ClosingCta.vue', { '~~/shared/console': shared, '~~/shared/pixels': pixels, '~~/shared/site': { SITE } }), {}, { ...parts(), ...commandLine(), HomePixels: component('website/components/home/Pixels.vue') }))
    const title = html.match(/<h2[^>]*>([\s\S]*?)<\/h2>/)?.[1] ?? ''
    const lines = [...title.matchAll(/<span class="px block">([^<]+)</g)].map(([, text]) => text!)
    // A word joiner holds the package name together on a phone; it reads as nothing.
    expect(title).toContain('nuxt-\u2060backend')
    expect(lines.map(text => text.replace('\u2060', ''))).toEqual(['Install the module.', 'Run nuxt-backend dev. Ship.'])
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
    expect(intoPlayground.length).toBeGreaterThanOrEqual(4)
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

describe('the homepage title', () => {
  const template = read('website/app.config.ts').match(/titleTemplate: '([^']+)'/)?.[1]

  // The hero says SITE.title; search results and tabs say SITE.seoTitle,
  // with Docus's template after it.
  it('is its own, not the hero\'s heading', () => {
    expect(read('website/content/index.md')).toContain(`  title: ${SITE.seoTitle}\n`)
    expect(read('website/components/home/Hero.vue')).toContain('SITE.title.split(\', \')')
  })

  // The hero sets the paragraph the homepage's Markdown for agents opens with
  // as two lines of names, so the two say the same things in the same order.
  it('is followed by the names in the paragraph of shared/site.ts', () => {
    const hero = read('website/components/home/Hero.vue')
    expect(hero).toContain('v-for="name in SITE.brings"')
    expect(hero).toContain('v-for="name in SITE.is"')
    const names = (sentence: string) => sentence.replace(/\.$/, '').split(/, | and an /).map(name => name.toLowerCase())
    const [brings, is] = SITE.lead.split(' for your client app. ')
    expect(names(brings!)).toEqual(SITE.brings.map(name => name.toLowerCase()))
    expect(names(is!)).toEqual(SITE.is.map(name => name.toLowerCase()))
  })

  it('reads as one title: what it does, what it runs on, the name once', () => {
    const title = template!.replace('%s', SITE.seoTitle)
    expect(title).toBe('Auth, billing, email and AI for Nuxt apps on Convex · Nuxt backend')
    expect(title).not.toMatch(/\.\s·/)
    expect(title.match(/backend/gi)).toHaveLength(1)
    expect(title).toContain('Convex')
  })
})
