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
interface HomeProvider {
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
  'Web Push': 'i-pixelarticons-smartphone',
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

/** The light each group's services wear, on the glass and in the hero: a `hue-*` class. */
export const GROUP_HUES: Record<typeof HOME_GROUPS[number], string> = { 'Access': 'hue-green', 'Data and AI': 'hue-cyan', 'Customers': 'hue-orange', 'Operations': 'hue-pink' }

/** One capability on the homepage: the service an app gets, and who runs it. */
interface HomeCapability {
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

/** A key that leads into the docs: what a reader does on the page it opens, never "read more". */
export interface HomeKey {
  label: string
  icon: string
}

/** A capability the homepage shows at work, on an instrument of its own (components/home/instrument). */
export interface HomeFeature {
  /** The capability it belongs to: an entry of HOME_CAPABILITIES. */
  capability: 'auth' | 'billing' | 'ai' | 'data' | 'email' | 'flags'
  title: string
  body: string
  docs: string
  key: HomeKey
}

export const HOME_FEATURES: readonly HomeFeature[] = [
  {
    capability: 'auth',
    title: 'Sign-in by code or passkey',
    body: 'The sign-in, profile and security pages come built. Everyone gets a workspace of their own.',
    docs: '/docs/build/auth/sign-in',
    key: { label: 'Set up sign-in', icon: 'i-pixelarticons-key' },
  },
  {
    capability: 'billing',
    title: 'Credits for every job',
    body: 'Held before the work, kept if it succeeds, given back if it fails. Plans, packs and prices are in one file.',
    docs: '/docs/build/billing/credits',
    key: { label: 'Sell credits', icon: 'i-pixelarticons-coins' },
  },
  {
    capability: 'data',
    title: 'Every screen in sync',
    body: 'When data changes, every page that reads it shows the change right away.',
    docs: '/docs/build/data/read-write',
    key: { label: 'Read and write data', icon: 'i-pixelarticons-database' },
  },
  {
    capability: 'ai',
    title: 'AI your users pay for',
    body: 'Every call checks the person, the rate, the budget and the credits, then streams the answer. Only a finished answer is charged.',
    docs: '/docs/build/ai/metered-actions',
    key: { label: 'Charge for AI', icon: 'i-pixelarticons-sparkles' },
  },
  {
    capability: 'email',
    title: 'Email in your brand',
    body: 'In the reader\'s language, with one-click unsubscribe. Your app sees every delivery live.',
    docs: '/docs/build/email/delivery',
    key: { label: 'Follow a delivery', icon: 'i-pixelarticons-mail-check' },
  },
  {
    capability: 'flags',
    title: 'Releases at your pace',
    body: 'Open a feature to a few people, then to everyone, from the admin console. Sign-ups, purchases and AI have a switch each.',
    docs: '/docs/operate/flags',
    key: { label: 'Roll out a feature', icon: 'i-pixelarticons-flag' },
  },
]

/** The one call behind each feature, as the docs write it: for the Markdown, since the page shows the feature itself. */
export const HOME_CALLS: Readonly<Record<HomeFeature['capability'], string>> = {
  auth: 'definePageMeta({ auth: true })',
  billing: 'await backend.billing.reserveCredits(ctx, { meter: \'credits\', value: 100 })',
  data: 'const strips = useQuery(api.strips.list, {})',
  ai: 'backend.ai.stream({ name, meter: \'credits\', cost: 2, args, handler })',
  email: 'const { status, isFailed } = useEmailStatus(emailId)',
  flags: 'await backend.flags.requireFlag(ctx, \'newEditor\')',
}

/** Whether a feature's docs say its API may still change. */
export const isExperimental = (capability: string): boolean => HOME_CAPABILITIES.find(entry => entry.capability === capability)?.status === 'experimental'

/** The backend folder `init` writes, by who writes each file after that. */
interface HomeFiles {
  owner: 'Yours' | 'Managed' | 'Generated'
  files: readonly string[]
}

export const HOME_FILES: readonly HomeFiles[] = [
  { owner: 'Yours', files: FACTS.files.own },
  { owner: 'Managed', files: FACTS.files.managed },
  { owner: 'Generated', files: FACTS.files.generated },
]

/** What each owner's files hold: for the Markdown, since the page has the files open. */
export const HOME_FILE_NOTES: Readonly<Record<HomeFiles['owner'], string>> = {
  Yours: 'export * deploys the package\'s functions, and defineBackend configures them.',
  Managed: 'The CLI rewrites them when the package changes them, or when your app starts or stops streaming AI text.',
  Generated: 'Your paths, brand and labels, and the list of functions you deploy.',
}

/** What the star export's functions are for, each group with the manifest's domains in it. */
export const FUNCTION_GROUPS: ReadonlyArray<{ name: string, domains: ReadonlyArray<keyof typeof FACTS.functions> }> = [
  { name: 'Sign-in and accounts', domains: ['auth', 'account', 'agents'] },
  { name: 'Billing and credits', domains: ['billing'] },
  { name: 'Email and notifications', domains: ['email', 'notifications'] },
  { name: 'Access and waitlist', domains: ['access', 'waitlist'] },
  { name: 'API keys and webhooks', domains: ['apiKeys', 'permissions', 'outgoing', 'webhooks'] },
  { name: 'AI, files and flags', domains: ['ai', 'storage', 'presence', 'flags', 'limits'] },
  { name: 'Activity and referrals', domains: ['events', 'referrals'] },
  { name: 'Admin console', domains: ['admin'] },
]

/** How many public functions the star export deploys. */
export const HOME_FUNCTIONS = Object.values(FACTS.functions).reduce((sum, count) => sum + count, 0)

/** One line of `backend.ts` at work: what the screen beside the file shows while the line is lit, and its parts for the Markdown. */
interface HomeWire {
  /** The line of code, as the file has it. */
  line: string
  /** What the line is about, in a word. */
  tab: string
  count: number
  unit: string
  what: string
  /** The page about it, and the key that opens it. */
  docs: string
  key: HomeKey
  /** What it brings, part by part: a group of functions with its size, or a name an app writes with what it does. */
  parts: ReadonlyArray<{ name: string, count: number } | { name: string, what: string }>
}

/** The three lines of `backend.ts`, in the file's order. */
export const HOME_WIRES: readonly HomeWire[] = [
  {
    line: 'export * from \'nuxt-backend/api\'',
    tab: 'Functions',
    count: HOME_FUNCTIONS,
    unit: 'functions',
    what: 'Written for you and deployed with your app: sign-in, billing, email, files and the admin console.',
    docs: '/docs/reference/backend',
    key: { label: 'See every function', icon: 'i-pixelarticons-bulletlist' },
    parts: FUNCTION_GROUPS.map(({ name, domains }) => ({ name, count: domains.reduce((sum, domain) => sum + FACTS.functions[domain], 0) })),
  },
  {
    line: 'export const backend = defineBackend(config)',
    tab: 'Setup',
    count: 1,
    unit: 'call',
    what: 'Your paths, brand and labels are in it already. Add a key to turn on more.',
    docs: '/docs/reference/backend#the-options',
    key: { label: 'See the options', icon: 'i-pixelarticons-sliders-horizontal' },
    parts: [
      { name: 'billing', what: 'Plans, credits and checkout' },
      { name: 'ai', what: 'Model calls paid in credits' },
      { name: 'access', what: 'Who may sign up, and when' },
      { name: 'flags', what: 'Flags of your own' },
      { name: 'limits', what: 'How often a person may write' },
      { name: 'hooks', what: 'Your code, when something happens' },
    ],
  },
  {
    line: 'export const { user, member, admin } = backend.functions',
    tab: 'Builders',
    count: 3,
    unit: 'builders',
    what: 'For the functions you write, each named for who may call them.',
    docs: '/docs/build/auth/access#pick-a-builder',
    key: { label: 'Pick a builder', icon: 'i-pixelarticons-contact' },
    parts: [
      { name: 'user', what: 'Anyone signed in' },
      { name: 'member', what: 'A member of the active workspace' },
      { name: 'admin', what: 'An administrator' },
    ],
  },
]

/** The billing providers, in the registry's order. The first is what an app gets unless it picks another; the docs call the rest experimental. */
export const HOME_PROVIDERS: ReadonlyArray<HomeProvider & { id: string, standard: boolean }> = FACTS.providers.map(({ id, name }, index) => ({ id, ...service(name), standard: index === 0 }))

/** One row of the provider table: what is compared, and each provider's answer. */
interface HomeProviderRow {
  name: string
  /** The same in a word or two, beside its lamp. */
  short: string
  cells: ReadonlyArray<{ provider: string, text: string, supported: boolean }>
}

/** What a value of the capability registry says to a reader, by row. A value without its words fails the build. */
const PROVIDER_WORDS = {
  pause: { name: 'Pause a subscription', short: 'Pause', words: { 'until-date': 'Until a date', 'until-resumed': 'Until resumed', 'none': 'No' } },
  refunds: { name: 'Refunds', short: 'Refunds', words: { partial: 'Any amount', full: 'Whole orders', none: 'No' } },
  invoices: { name: 'Invoices', short: 'Invoices in the app', words: { link: 'Hosted page', pdf: 'PDF', none: 'By email' } },
  meters: { name: 'Usage billing past the credits', short: 'Usage billing', words: { true: 'Yes', false: 'No' } },
  currencies: { name: 'Several currencies', short: 'Currencies', words: { true: 'Yes', false: 'No' } },
} as const satisfies Record<string, { name: string, short: string, words: Record<string, string> }>

export const HOME_PROVIDER_ROWS: readonly HomeProviderRow[] = Object.entries(PROVIDER_WORDS).map(([row, { name, short, words }]) => ({
  name,
  short,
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
  reads: ['check', 'doctor', 'capabilities', 'billing_check', 'inbox', 'docs'],
  writes: ['fix', 'env_push'],
} as const

/** The coding agents the docs name, each a maker's own mark. */
export const HOME_AGENTS: readonly HomeProvider[] = [
  { name: 'Claude Code', icon: 'i-simple-icons-claude' },
  { name: 'Codex', icon: 'i-simple-icons-openai' },
  { name: 'Cursor', icon: 'i-simple-icons-cursor' },
  { name: 'Copilot', icon: 'i-simple-icons-githubcopilot' },
]

/** The parts of the app an agent has a skill for, in the package's order: `nuxt-backend-<name>` each. */
export const HOME_SKILLS = ['auth', 'billing', 'growth', 'email', 'ai', 'data', 'ui', 'ship'] as const

/** One part of the agent kit. */
interface HomeAgentTool {
  title: string
  body: string
  /** What it is made of, by name. */
  parts: ReadonlyArray<{ label: string, items: readonly string[] }>
  docs: string
  key: HomeKey
}

export const HOME_AGENT_TOOLS: readonly HomeAgentTool[] = [
  {
    title: 'It knows the package by heart',
    body: `One core skill and ${inWords(FACTS.taskSkills)} task skills come inside the package, so your agent works from the version you have installed.`,
    parts: [{ label: 'A skill for each part of your app', items: HOME_SKILLS }],
    docs: '/docs/start/agents#skills',
    key: { label: 'See the skills', icon: 'i-pixelarticons-teach' },
  },
  {
    title: 'It asks before it writes',
    body: 'The MCP server reads your project and shows the plan. Your files change when you allow it.',
    parts: [{ label: 'Reads', items: HOME_MCP_TOOLS.reads }, { label: 'Asks first', items: HOME_MCP_TOOLS.writes }],
    docs: '/docs/start/agents#the-developer-mcp-server',
    key: { label: 'Connect the server', icon: 'i-pixelarticons-plug' },
  },
  {
    title: 'It reads these docs too',
    body: 'Add .md to any address and the page turns into Markdown. An open MCP server searches all of them.',
    parts: [{ label: 'On this site', items: ['/llms.txt', '/llms-full.txt', '/sitemap.md'] }],
    docs: '/docs/start/agents/docs-for-agents',
    key: { label: 'See what it can read', icon: 'i-pixelarticons-file-text' },
  },
]
