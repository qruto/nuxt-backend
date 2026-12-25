import FACTS from './home-facts.json'

/**
 * What the homepage lists, once: the capabilities and who runs each, the
 * features shown at work, the files of the backend folder, the provider
 * table and the agent kit. The page renders these and the
 * homepage's Markdown for agents says them (shared/agent-markdown.ts), so
 * the two never drift. Every figure comes from home-facts.json, which
 * `pnpm docs:lookups` writes from the registries. test/docs/homepage.test.ts
 * holds the capabilities to the registry, each status to its docs page and
 * every link to a page that exists.
 */

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']

/** A count as prose writes it: a word up to twelve, digits above. */
export const inWords = (count: number): string => WORDS[count] ?? String(count)

/** The same, to open a sentence or a title. */
export const inWordsCapitalized = (count: number): string => inWords(count).replace(/^\w/, letter => letter.toUpperCase())

/** The line over the hero's title: what the package is, counted. */
export const HOME_TALLY = `One module · ${inWords(FACTS.capabilities)} capabilities · ${inWords(FACTS.providers.length)} billing providers`

/** A service the package runs on: its name, and its own mark. */
export interface HomeProvider {
  name: string
  icon: string
}

const SERVICE_ICONS = {
  'Better Auth': 'i-simple-icons-betterauth',
  'Convex': 'i-simple-icons-convex',
  'Convex AI Gateway': 'i-simple-icons-convex',
  'Polar': 'i-brand-polar',
  'Stripe': 'i-simple-icons-stripe',
  'Dodo Payments': 'i-simple-icons-dodopayments',
  'Creem': 'i-brand-creem',
  'Resend': 'i-simple-icons-resend',
  'Web Push': 'i-lucide-smartphone',
  'Vercel': 'i-simple-icons-vercel',
  'Vercel AI Gateway': 'i-simple-icons-vercel',
  'Vercel BotID': 'i-simple-icons-vercel',
  'Cloudflare Turnstile': 'i-simple-icons-cloudflare',
  'Sentry': 'i-simple-icons-sentry',
} as const

const service = (name: string): HomeProvider => {
  const icon = (SERVICE_ICONS as Record<string, string>)[name]
  if (!icon) throw new Error(`home.ts: no mark for ${name}`)
  return { name, icon }
}
const PAYMENTS = FACTS.providers.map(provider => service(provider.name))

/** The four things a client app needs a backend for, which the capabilities are grouped by. */
export const HOME_GROUPS = ['Access', 'Data and AI', 'Customers', 'Operations'] as const

/** One capability on the homepage: the service an app gets, and who runs it. */
export interface HomeCapability {
  /** Its name, as the registry and `doctor --only` have it. */
  capability: string
  /** The service it is, as a reader would ask for it. */
  title: string
  group: typeof HOME_GROUPS[number]
  /** What an app gets from it, a few nouns long. */
  gives: string
  /** Who runs it, from the registry's providers; for the payments, each billing provider an app can pick. */
  by: readonly HomeProvider[]
  /** `available` lights green; `experimental` amber, for one whose docs say its API may still change. */
  status: 'available' | 'experimental'
  docs: string
}

export const HOME_CAPABILITIES: readonly HomeCapability[] = [
  { capability: 'auth', title: 'Sign-in and sessions', group: 'Access', gives: 'Email codes, passkeys, workspaces and invites', by: [service('Better Auth')], status: 'available', docs: '/docs/build/auth' },
  { capability: 'data', title: 'Database', group: 'Data and AI', gives: 'Realtime queries, search and file storage', by: [service('Convex')], status: 'available', docs: '/docs/build/data' },
  { capability: 'jobs', title: 'Background jobs', group: 'Data and AI', gives: 'Workflows, schedules and queues', by: [service('Convex')], status: 'available', docs: '/docs/build/data/jobs' },
  { capability: 'billing', title: 'Payments', group: 'Customers', gives: 'Plans, credits, promotions, gifts and referrals', by: PAYMENTS, status: 'available', docs: '/docs/build/billing' },
  { capability: 'email', title: 'Email', group: 'Customers', gives: 'Branded templates, topics and one-click unsubscribe', by: [service('Resend')], status: 'available', docs: '/docs/build/email' },
  { capability: 'notifications', title: 'Notifications', group: 'Customers', gives: 'An in-app inbox, and push to phones and desktops', by: [service('Web Push')], status: 'available', docs: '/docs/build/email/notifications' },
  { capability: 'ai', title: 'AI models', group: 'Data and AI', gives: 'Metered calls, streamed answers and chat', by: [service('Convex AI Gateway'), service('Vercel AI Gateway')], status: 'experimental', docs: '/docs/build/ai' },
  { capability: 'protection', title: 'Bot protection', group: 'Access', gives: 'Checks before a code is sent or an account is made', by: [service('Vercel BotID'), service('Cloudflare Turnstile')], status: 'available', docs: '/docs/build/auth/sign-in/bots' },
  { capability: 'monitoring', title: 'Error monitoring', group: 'Operations', gives: 'Error reports, cron check-ins and a health endpoint', by: [service('Sentry')], status: 'available', docs: '/docs/operate/monitoring' },
  { capability: 'flags', title: 'Feature flags', group: 'Access', gives: 'Rollouts, kill switches and a maintenance banner', by: [service('Convex')], status: 'available', docs: '/docs/operate/flags' },
  { capability: 'analytics', title: 'Revenue analytics', group: 'Operations', gives: 'Revenue, churn and funnels in the admin console', by: PAYMENTS, status: 'available', docs: '/docs/build/growth/measure' },
  { capability: 'hosting', title: 'Hosting', group: 'Operations', gives: 'One-command production, on any host that runs Nuxt', by: [service('Vercel')], status: 'available', docs: '/docs/ship' },
]

/** A capability the homepage shows at work, on an instrument of its own (components/home/instrument). */
export interface HomeFeature {
  /** The capability it belongs to: an entry of HOME_CAPABILITIES. */
  capability: 'auth' | 'billing' | 'ai' | 'data' | 'email' | 'flags'
  title: string
  body: string
  /** The one call behind it, as the docs write it. */
  code: string
  docs: string
}

export const HOME_FEATURES: readonly HomeFeature[] = [
  {
    capability: 'auth',
    title: 'Sign-in without passwords',
    body: 'Email codes and passkeys, with the sign-in, profile and security pages already built. Everyone gets a workspace of their own the first time they sign in.',
    code: 'definePageMeta({ auth: true })',
    docs: '/docs/build/auth/sign-in',
  },
  {
    capability: 'billing',
    title: 'Credits that wait for the work',
    body: 'Hold credits before a job starts, charge them when it succeeds, and give them back when it fails. Plans, packs and prices live in one catalog file.',
    code: 'await backend.billing.reserveCredits(ctx, { meter: \'credits\', value: 100 })',
    docs: '/docs/build/billing/credits#hold-credits-for-a-queued-job',
  },
  {
    capability: 'data',
    title: 'Pages that update themselves',
    body: 'When data changes, every open tab that reads it changes too. There is nothing to refetch and no socket to manage.',
    code: 'const strips = useQuery(api.strips.list, {})',
    docs: '/docs/build/data/read-write',
  },
  {
    capability: 'ai',
    title: 'AI paid for in credits',
    body: 'Each call checks the person, the rate limit and the budget, then takes its credits. The answer streams in, and a call that fails gives them back.',
    code: 'backend.ai.stream({ name, meter: \'credits\', cost: 2, args, handler })',
    docs: '/docs/build/ai/metered-actions',
  },
  {
    capability: 'email',
    title: 'Email you can follow',
    body: 'Branded templates in the reader\'s language, one-click unsubscribe, and the delivery status of every message, live in your app.',
    code: 'const { status, isFailed } = useEmailStatus(emailId)',
    docs: '/docs/build/email/delivery',
  },
  {
    capability: 'flags',
    title: 'Switches for the bad days',
    body: 'Roll a feature out to a few people, then to everyone, without a deploy. Pause sign-ups, purchases or AI the moment something goes wrong.',
    code: 'await backend.flags.requireFlag(ctx, \'newEditor\')',
    docs: '/docs/operate/flags',
  },
]

/** Whether a feature's docs say its API may still change: its screen is amber. */
export const isExperimental = (capability: string): boolean => HOME_CAPABILITIES.find(entry => entry.capability === capability)?.status === 'experimental'

/** The backend folder `init` writes, by who writes each file after that. */
export interface HomeFiles {
  owner: string
  files: readonly string[]
  what: string
}

export const HOME_FILES: readonly HomeFiles[] = [
  { owner: 'Yours', files: FACTS.files.own, what: 'The star deploys the package\'s functions; defineBackend configures them.' },
  { owner: 'Managed', files: FACTS.files.managed, what: 'The CLI rewrites them when the package changes them, or when your app starts or stops streaming AI text.' },
  { owner: 'Generated', files: FACTS.files.generated, what: 'Your paths, brand and labels, and the list of functions you deploy.' },
]

/** How many public functions the star export deploys. */
export const HOME_FUNCTIONS = FACTS.functions

/** One line of `backend.ts` at work: what the counter shows while the line is lit. */
export interface HomeWire {
  /** The line of code, as the file has it. */
  line: string
  count: number
  unit: string
  what: string
}

/** The three lines of `backend.ts`, in the file's order. */
export const HOME_WIRES: readonly HomeWire[] = [
  { line: 'export * from \'nuxt-backend/api\'', count: HOME_FUNCTIONS, unit: 'functions', what: 'Deployed under your own names, ready to call from a page.' },
  { line: 'export const backend = defineBackend(config)', count: 1, unit: 'call', what: 'Sets the paths, the brand and the labels. Add a key to turn on billing or AI.' },
  { line: 'export const { user, member, admin } = backend.functions', count: 3, unit: 'builders', what: 'For your own functions, each named for who may call it.' },
]

/** The billing providers, in the registry's order. The first is what an app gets unless it picks another; the docs call the rest experimental. */
export const HOME_PROVIDERS: ReadonlyArray<HomeProvider & { id: string, standard: boolean }> = FACTS.providers.map(({ id, name }, index) => ({ id, ...service(name), standard: index === 0 }))

/** One row of the provider table: what is compared, and each provider's answer. */
export interface HomeProviderRow {
  name: string
  cells: ReadonlyArray<{ provider: string, text: string, supported: boolean }>
}

/** What a value of the capability registry says to a reader, by row. A value without its words fails the build. */
const PROVIDER_WORDS = {
  pause: { name: 'Pause a subscription', words: { 'until-date': 'Until a date', 'until-resumed': 'Until resumed', 'none': 'No' } },
  refunds: { name: 'Refunds', words: { partial: 'Any amount', full: 'Whole orders', none: 'No' } },
  invoices: { name: 'Invoices', words: { link: 'Hosted page', pdf: 'PDF', none: 'By email only' } },
  meters: { name: 'Bill usage past the credits', words: { true: 'Yes', false: 'No' } },
  currencies: { name: 'Several currencies', words: { true: 'Yes', false: 'No' } },
} as const satisfies Record<string, { name: string, words: Record<string, string> }>

export const HOME_PROVIDER_ROWS: readonly HomeProviderRow[] = Object.entries(PROVIDER_WORDS).map(([row, { name, words }]) => ({
  name,
  cells: FACTS.providers.map((provider) => {
    const value = String(provider[row as keyof typeof PROVIDER_WORDS])
    const text = (words as Record<string, string>)[value]
    if (!text) throw new Error(`home.ts: no words for \`${row}: ${value}\``)
    return { provider: provider.id, text, supported: value !== 'none' && value !== 'false' }
  }),
}))

/** What `doctor` knows: every finding it can report, and how many fail a production check rather than warn. */
export const HOME_FINDINGS = FACTS.findings

/** The command that writes the agent files into an app: the skills, the `AGENTS.md` section and the MCP server. */
export const AGENT_FILES_COMMAND = 'npx nuxt-backend init --agents'

/** The tools of the developer MCP server (src/mcp): those that only read, and those that write once a person agrees. */
export const HOME_MCP_TOOLS = {
  reads: ['doctor', 'capabilities', 'upgrade_plan', 'billing_check', 'inbox', 'docs'],
  writes: ['fix', 'upgrade', 'env_push'],
} as const

/** The coding agents the docs name, each a maker's own mark. */
export const HOME_AGENTS: readonly HomeProvider[] = [
  { name: 'Claude Code', icon: 'i-simple-icons-claude' },
  { name: 'Codex', icon: 'i-simple-icons-openai' },
  { name: 'Cursor', icon: 'i-simple-icons-cursor' },
  { name: 'Copilot', icon: 'i-simple-icons-githubcopilot' },
]

/** The parts of the app an agent has a skill for, in the package's order: `nuxt-backend-<name>` each. */
export const HOME_SKILLS = ['auth', 'billing', 'growth', 'email', 'ai', 'data', 'ui', 'ship', 'upgrade'] as const

/** One part of the agent kit. */
export interface HomeAgentTool {
  title: string
  body: string
  /** What it is made of, by name. */
  parts: ReadonlyArray<{ label: string, items: readonly string[] }>
  link: { to: string, label: string }
}

export const HOME_AGENT_TOOLS: readonly HomeAgentTool[] = [
  {
    title: 'Skills that match your version',
    body: `One core skill and ${inWords(FACTS.taskSkills)} task skills. They ship inside the package, so they fit the version you run.`,
    parts: [{ label: 'A skill for each part of your app', items: HOME_SKILLS }],
    link: { to: '/docs/start/agents#skills', label: 'Agent skills' },
  },
  {
    title: 'An MCP server for your project',
    body: 'It runs on your machine, shows a plan before it writes, and writes only once you agree.',
    parts: [{ label: 'Reads', items: HOME_MCP_TOOLS.reads }, { label: 'Asks first', items: HOME_MCP_TOOLS.writes }],
    link: { to: '/docs/start/agents#the-developer-mcp-server', label: 'Developer MCP server' },
  },
  {
    title: 'Docs an agent can read',
    body: 'Every page is Markdown too, llms.txt lists them, and an MCP server searches them with no sign-in.',
    parts: [{ label: 'On this site', items: ['/llms.txt', '/llms-full.txt', '/sitemap.md'] }],
    link: { to: '/docs/start/agents/docs-for-agents', label: 'Docs for agents' },
  },
]
